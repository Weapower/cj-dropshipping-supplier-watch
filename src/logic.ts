/**
 * Pure logic: parsing product references, snapshots, change detection and
 * replacement ranking. No network access, so it is unit-testable.
 */
import type { CjListProduct, CjProductDetail, CjVariant, Inventory, ProductRef } from './cj.js';
import { CJ_TOKEN } from './config.js';

export type ProblemType = 'removed' | 'not-on-sale' | 'out-of-stock' | 'low-stock' | 'price-increase';
export type InfoType = 'price-decrease' | 'back-in-stock' | 'new';

export interface Change {
    type: ProblemType | InfoType;
    isProblem: boolean;
    message: string;
    before: number | string | null;
    after: number | string | null;
}

export interface VariantSnapshot {
    name: string;
    sku: string | null;
    price: number | null;
    /** null = stock could not be read */
    stock: number | null;
}

export interface Snapshot {
    pid: string;
    name: string;
    sku: string | null;
    image: string | null;
    onSale: boolean;
    price: number | null;
    /** null = stock could not be read */
    stock: number | null;
    variants: Record<string, VariantSnapshot>;
    checkedAt: string;
}

export interface Settings {
    country: string; // two-letter code, or "ANY"
    priceIncreasePercent: number;
    lowStock: number;
}

export function toNumber(v: unknown): number | null {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v !== 'string') return null;
    const m = /-?\d+(?:\.\d+)?/.exec(v.replace(',', '.'));
    return m ? Number(m[0]) : null;
}

/** Accepts a CJ product link, a product ID (pid), a product SKU or a variant SKU. */
export function parseProductRef(input: string): ProductRef | null {
    const s = input.trim();
    if (!s) return null;
    const fromUrl = /-p-([0-9A-Za-z-]{6,})\.html/i.exec(s);
    if (fromUrl) return { pid: fromUrl[1] };
    const pidParam = /[?&](?:pid|id)=([0-9A-Za-z-]{6,})/i.exec(s);
    if (/^https?:\/\//i.test(s)) return pidParam ? { pid: pidParam[1] } : null;
    if (/^CJ[A-Z0-9]+-.+/i.test(s)) return { variantSku: s };
    if (/^CJ[A-Z0-9]+$/i.test(s)) return { productSku: s.toUpperCase() };
    if (/^[0-9A-Fa-f-]{10,}$/.test(s)) return { pid: s };
    return null;
}

export function refLabel(ref: ProductRef): string {
    return 'pid' in ref ? ref.pid : 'productSku' in ref ? ref.productSku : ref.variantSku;
}

const sumFor = (map: Record<string, number>, country: string): number =>
    country === 'ANY' ? Object.values(map).reduce((a, b) => a + b, 0) : (map[country] ?? 0);

/** Stock of one variant from the details response (older field), or null if absent. */
export function variantStock(v: CjVariant, country: string): number | null {
    if (!v.inventories || v.inventories.length === 0) return null;
    const relevant = country === 'ANY' ? v.inventories : v.inventories.filter((i) => (i.countryCode ?? '').toUpperCase() === country);
    return relevant.reduce((n, i) => n + (toNumber(i.totalInventory) ?? 0), 0);
}

/**
 * Builds the product state. Stock comes from the inventory endpoint when available
 * (per variant, else per product), then from the details response; null if neither has it.
 */
export function snapshot(d: CjProductDetail, country: string, inventory: Inventory | null = null): Snapshot {
    const variants: Record<string, VariantSnapshot> = {};
    for (const v of d.variants ?? []) {
        if (!v.vid) continue;
        const fromInventory = inventory?.byVid[v.vid];
        variants[v.vid] = {
            name: v.variantKey || v.variantNameEn || v.variantSku || v.vid,
            sku: v.variantSku ?? null,
            price: toNumber(v.variantSellPrice),
            stock: fromInventory ? sumFor(fromInventory, country) : variantStock(v, country),
        };
    }
    const prices = Object.values(variants).map((v) => v.price).filter((p): p is number => p !== null);
    const price = prices.length ? Math.min(...prices) : toNumber(d.sellPrice);
    const variantStocks = Object.values(variants).map((v) => v.stock);
    let stock: number | null = null;
    if (variantStocks.length && variantStocks.every((x) => x !== null)) stock = (variantStocks as number[]).reduce((a, b) => a + b, 0);
    else if (inventory && Object.keys(inventory.byCountry).length) stock = sumFor(inventory.byCountry, country);
    else if (inventory) stock = 0; // inventory endpoint answered but lists no stock anywhere
    return {
        pid: d.pid,
        name: d.productNameEn ?? d.productSku ?? d.pid,
        sku: d.productSku ?? null,
        image: d.bigImage ?? null,
        onSale: d.status === undefined || d.status === null || String(d.status) === '3',
        price,
        stock,
        variants,
        checkedAt: new Date().toISOString(),
    };
}

const pct = (before: number, after: number) => Math.round(((after - before) / before) * 1000) / 10;
const money = (n: number | null) => (n === null ? 'n/a' : `$${n.toFixed(2)}`);

/**
 * Compares the current snapshot with the previous one. Conditions that are bad on
 * their own (removed, off sale, out of stock, low stock) are reported even on the
 * first run; price changes need a previous run.
 */
export function compare(prev: Snapshot | null, cur: Snapshot | null, s: Settings): Change[] {
    const where = s.country === 'ANY' ? 'all warehouses' : `${s.country} warehouses`;
    if (!cur) {
        return [{ type: 'removed', isProblem: true, message: 'Product no longer available on CJ (removed or not found).', before: prev?.name ?? null, after: null }];
    }
    const changes: Change[] = [];
    if (!prev) changes.push({ type: 'new', isProblem: false, message: 'First check: saved as the reference for future runs.', before: null, after: null });
    if (!cur.onSale) changes.push({ type: 'not-on-sale', isProblem: true, message: 'Product is not on sale on CJ right now.', before: null, after: null });

    if (cur.stock === null) {
        // Stock couldn't be read this time: say nothing rather than raise a false alarm.
    } else if (cur.stock === 0) {
        changes.push({ type: 'out-of-stock', isProblem: true, message: `Out of stock in ${where}.`, before: prev?.stock ?? null, after: 0 });
    } else if (cur.stock < s.lowStock) {
        changes.push({ type: 'low-stock', isProblem: true, message: `Low stock: ${cur.stock} left in ${where} (alert below ${s.lowStock}).`, before: prev?.stock ?? null, after: cur.stock });
    } else if (prev && prev.stock === 0) {
        changes.push({ type: 'back-in-stock', isProblem: false, message: `Back in stock: ${cur.stock} in ${where}.`, before: 0, after: cur.stock });
    }

    if (prev) {
        // Largest price move among variants present in both runs.
        type Move = { name: string; before: number; after: number; change: number };
        let worst = null as Move | null;
        let best = null as Move | null;
        for (const [vid, v] of Object.entries(cur.variants)) {
            const old = prev.variants[vid];
            if (!old || old.price === null || v.price === null || old.price <= 0) continue;
            const change = pct(old.price, v.price);
            if (!worst || change > worst.change) worst = { name: v.name, before: old.price, after: v.price, change };
            if (!best || change < best.change) best = { name: v.name, before: old.price, after: v.price, change };
        }
        if (!worst && prev.price && cur.price) {
            const change = pct(prev.price, cur.price);
            worst = best = { name: 'product', before: prev.price, after: cur.price, change };
        }
        if (worst && worst.change >= s.priceIncreasePercent) {
            changes.push({
                type: 'price-increase',
                isProblem: true,
                message: `Price up ${worst.change}% (${worst.name}: ${money(worst.before)} → ${money(worst.after)}).`,
                before: worst.before,
                after: worst.after,
            });
        } else if (best && best.change <= -1) {
            changes.push({ type: 'price-decrease', isProblem: false, message: `Price down ${Math.abs(best.change)}% (${best.name}: ${money(best.before)} → ${money(best.after)}).`, before: best.before, after: best.after });
        }
    }
    return changes;
}

export function slugify(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'product';
}

/** Public CJ product page, with the referral token so new visitors who sign up are credited. */
export function productUrl(pid: string, name: string): string {
    return `https://cjdropshipping.com/product/${slugify(name)}-p-${pid}.html?token=${CJ_TOKEN}`;
}

function stem(w: string): string {
    let r = w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w;
    // cleaner / cleaning -> clean, so one idea is not counted twice. hasWord adds the endings back.
    const m = r.match(/^(.{4,})(ing|er)$/);
    if (m) r = m[1];
    return r;
}

/** Meaningful words of a search phrase (lowercase, no filler words). */
export function keywordWords(text: string): string[] {
    return text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d/.test(w))
        .map(stem);
}

/** True when the name contains the word as a whole word (plural "s"/"es" allowed): "dish" matches "dishes", not "dishcloth". */
export function hasWord(name: string, word: string): boolean {
    const w = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${w}(s|es|er|ers|ing)?([^a-z0-9]|$)`, 'i').test(name);
}

/** Share (0-1) of the phrase's words found (as whole words) in the product name. */
export function relevance(name: string, phrase: string): number {
    const words = keywordWords(phrase);
    if (words.length === 0) return 1;
    return words.filter((w) => hasWord(name, w)).length / words.length;
}

/** Product types too vague to prove two products are alike on their own. */
const VAGUE_TYPES = new Set(['machine', 'tool', 'device', 'kit', 'accessory', 'accessorie', 'gadget', 'product', 'item', 'light', 'lamp', 'holder', 'organizer', 'box', 'bag', 'case', 'cover', 'stand']);

/** Main product type: the last meaningful word of the title's first part ("...Swivel Chair" -> chair). */
export function productType(name: string): string | null {
    const words = keywordWords(name.split(/[,|(]/)[0]);
    return words.length ? words[words.length - 1] : null;
}

/**
 * Is a candidate similar enough to replace the original product? Either it shares most of
 * the original's first 4 meaningful words, or the same specific product type plus one more word.
 * Tuned on real CJ titles: no match is better than a wrong one.
 */
export function isSimilar(candidate: string, original: string): boolean {
    // "Oil Sprayer ... For Air Fryer" is an accessory, not an air fryer: only the part before "for" counts.
    const before = candidate.split(/\s+for\s+/i)[0];
    const cand = before.trim().split(/\s+/).length >= 2 ? before : candidate;
    const all = [...new Set(keywordWords(original))];
    const q = all.slice(0, 4);
    if (q.length === 0) return true;
    const hits = q.filter((w) => hasWord(cand, w)).length;
    const needed = q.length <= 2 ? q.length : Math.max(2, Math.ceil(q.length * 0.6));
    if (hits >= needed) return true;
    const type = productType(original);
    if (type && !VAGUE_TYPES.has(type) && hasWord(cand, type)) {
        return all.slice(0, 8).filter((w) => w !== type && !VAGUE_TYPES.has(w) && hasWord(cand, w)).length >= 1;
    }
    return false;
}

const STOP = new Set([
    'for', 'and', 'with', 'the', 'a', 'an', 'of', 'to', 'in', 'on', 'new', 'hot', 'sale', 'style', 'women', 'men', 'womens', 'mens', 'pcs', 'set', 'pc', 'kids',
    // Marketing words that appear in thousands of CJ titles and say nothing about the product type.
    'portable', 'foldable', 'folding', 'intelligent', 'smart', 'creative', 'fashion', 'household', 'home', 'mini', 'simple', 'multifunctional', 'multi',
    'function', 'travel', 'edition', 'high', 'quality', 'premium', 'upgraded', 'usb', 'electric', 'outdoor', 'indoor', 'japanese', 'nordic', 'european',
    'retro', 'arrival', 'summer', 'winter', 'cute', 'large', 'small', 'big', 'adjustable', 'wireless', 'rechargeable', 'professional', 'luxury',
    'personality', 'temperament', 'fashionable', 'unisex', 'universal', 'dust', 'protection', 'proof', 'decor', 'gift', 'gifts',
]);

/** Short search phrase from a product name, used to look for similar products. */
export function replacementQuery(name: string, maxWords = 4): string {
    const words = name
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d/.test(w));
    return words.slice(0, maxWords).join(' ');
}

export interface Replacement {
    pid: string;
    name: string;
    sku: string | null;
    price: number | null;
    stockInCountry: number | null;
    storesSelling: number | null;
    deliveryDays: string | null;
    freeShipping: boolean;
    image: string | null;
    url: string;
}

/** Picks the best alternatives: in stock, similar or lower price, most popular first. */
export function rankReplacements(list: CjListProduct[], exclude: string, currentPrice: number | null, minStock: number, n: number, originalName = ''): Replacement[] {
    const seen = new Set<string>();
    const unique = list.filter((p) => p.id && p.id !== exclude && !seen.has(p.id) && seen.add(p.id));
    // Only products whose name shares at least half of the search words: no match is better than a wrong one.
    const relevant = originalName ? unique.filter((p) => isSimilar(p.nameEn ?? '', originalName)) : unique;
    return relevant
        .filter((p) => (toNumber(p.warehouseInventoryNum) ?? minStock) >= Math.max(1, minStock))
        .map((p) => ({ p, price: toNumber(p.nowPrice) ?? toNumber(p.sellPrice) }))
        .sort((a, b) => {
            const okA = currentPrice === null || (a.price !== null && a.price <= currentPrice * 1.1) ? 1 : 0;
            const okB = currentPrice === null || (b.price !== null && b.price <= currentPrice * 1.1) ? 1 : 0;
            return okB - okA || (toNumber(b.p.listedNum) ?? 0) - (toNumber(a.p.listedNum) ?? 0);
        })
        .slice(0, n)
        .map(({ p, price }) => toFound(p, price));
}

export function toFound(p: CjListProduct, price = toNumber(p.nowPrice) ?? toNumber(p.sellPrice)): Replacement {
    const name = p.nameEn ?? p.sku ?? p.id;
    return {
        pid: p.id,
        name,
        sku: p.sku ?? null,
        price,
        stockInCountry: toNumber(p.warehouseInventoryNum),
        storesSelling: toNumber(p.listedNum),
        deliveryDays: p.deliveryCycle ?? null,
        freeShipping: p.addMarkStatus === 1,
        image: p.bigImage ?? null,
        url: productUrl(p.id, name),
    };
}

/** Suggested retail price and margin for a cost price, rounded to .99. */
export function pricing(cost: number | null, markup: number): { retail: number | null; margin: number | null; marginPercent: number | null } {
    if (cost === null || cost <= 0) return { retail: null, margin: null, marginPercent: null };
    const retail = Math.max(Math.ceil(cost * markup) - 0.01, Math.round(cost * 100 + 1) / 100);
    const margin = Math.round((retail - cost) * 100) / 100;
    return { retail, margin, marginPercent: Math.round((margin / retail) * 1000) / 10 };
}
