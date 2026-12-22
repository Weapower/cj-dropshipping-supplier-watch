import { Actor, log } from 'apify';

import { CjClient, CjError, REMOVED_CODES, getInventory, getProduct, listMyProducts, searchProducts, type CjListProduct, type ProductRef, type TokenCache } from './cj.js';
import { CHARGE_EVENT, CJ_API_BASE, CJ_REGISTER_URL, STATE_STORE_NAME } from './config.js';
import {
    compare,
    parseProductRef,
    pricing,
    productUrl,
    rankReplacements,
    refLabel,
    relevance,
    toNumber,
    replacementQuery,
    snapshot,
    toFound,
    type Change,
    type ProblemType,
    type Replacement,
    type Settings,
    type Snapshot,
} from './logic.js';
import { renderFindReport, renderSetupPage, renderWatchReport, type FindRow, type WatchRow } from './report.js';

interface Input {
    cjApiKey: string;
    mode?: 'watch' | 'find';
    products?: string[];
    watchMyProducts?: boolean;
    maxProducts?: number;
    country?: string;
    priceIncreasePercent?: number;
    lowStock?: number;
    findReplacements?: boolean;
    replacementsPerProblem?: number;
    monitorId?: string;
    keywords?: string[];
    maxResultsPerKeyword?: number;
    minPrice?: number;
    maxPrice?: number;
    sortBy?: 'popular' | 'cheapest' | 'newest' | 'most-stock';
    strictMatch?: boolean;
    markup?: number;
    showPoweredBy?: boolean;
}

interface Baseline {
    monitorId: string;
    updatedAt: string;
    country: string;
    snapshots: Record<string, Snapshot>;
    /** What the user typed (SKU, link label) -> CJ product ID, so a removed product keeps its name. */
    aliases?: Record<string, string>;
}

await Actor.init();

const input = (await Actor.getInput<Input>()) ?? ({} as Input);
const apiKey = (input.cjApiKey ?? process.env.CJ_API_KEY ?? '').trim();
if (!apiKey) {
    // No key (for example Apify's automatic test run): finish cleanly with setup instructions.
    const setup = await Actor.openKeyValueStore();
    await setup.setValue('REPORT', renderSetupPage(), { contentType: 'text/html; charset=utf-8' });
    await setup.setValue('SUMMARY', { setupNeeded: true, message: 'Add your CJ API key (My CJ > Authorization > API) to the input and run again.', createAccountUrl: CJ_REGISTER_URL });
    await Actor.exit('Add your CJ API key to start: CJdropshipping > My CJ > Authorization > API. No CJ account yet? Create one for free, the link is in the input description.');
}
const mode = input.mode ?? 'watch';
const country = (input.country ?? 'ANY').toUpperCase();
const countryParam = country === 'ANY' ? undefined : country;
const markup = Math.min(Math.max(input.markup ?? 2.5, 1), 20);
const showPoweredBy = input.showPoweredBy ?? true;

const stateStore = await Actor.openKeyValueStore(STATE_STORE_NAME);
const tokenCache: TokenCache = {
    get: async (k) => stateStore.getValue(k),
    set: async (k, v) => stateStore.setValue(k, v),
};
const cj = new CjClient(apiKey, CJ_API_BASE, tokenCache, Number(process.env.CJ_MIN_INTERVAL_MS ?? 1100));
const store = await Actor.openKeyValueStore();
let stopped = false;

async function chargeOne(): Promise<boolean> {
    try {
        const r = await Actor.charge({ eventName: CHARGE_EVENT });
        if (r?.eventChargeLimitReached) {
            stopped = true;
            log.warning('Maximum cost per run reached, stopping.');
            return false;
        }
    } catch (err) {
        log.debug(`Charging skipped: ${(err as Error).message}`);
    }
    return true;
}

try {
    await cj.authenticate();
} catch (err) {
    await Actor.fail((err as Error).message);
}

const generatedAt = new Date().toISOString();

if (mode === 'find') {
    // ---------------- FIND MODE ----------------
    const keywords = (input.keywords ?? []).map((k) => k.trim()).filter(Boolean);
    if (keywords.length === 0) await Actor.fail('Find mode needs at least one keyword (for example "posture corrector").');
    const maxPer = Math.max(1, Math.min(input.maxResultsPerKeyword ?? 20, 500));
    const sortMap = { popular: [1, 'desc'], cheapest: [2, 'asc'], newest: [3, 'desc'], 'most-stock': [4, 'desc'] } as const;
    const [orderBy, sort] = sortMap[input.sortBy ?? 'popular'];
    const rows: FindRow[] = [];

    const strict = input.strictMatch ?? true;
    for (const keyword of keywords) {
        // 1) Collect candidates from CJ (several pages if the keyword filter removes off-topic products).
        const candidates = new Map<string, CjListProduct>();
        let matching = 0;
        for (let page = 1; page <= 10 && matching < maxPer && !stopped; page++) {
            let res;
            try {
                res = await searchProducts(cj, {
                    keyWord: keyword,
                    countryCode: countryParam,
                    startSellPrice: input.minPrice,
                    endSellPrice: input.maxPrice,
                    orderBy,
                    sort,
                    page,
                    size: 100,
                });
            } catch (err) {
                log.warning(`Search "${keyword}" failed: ${(err as Error).message}`);
                break;
            }
            for (const p of res.products) {
                if (!p.id || candidates.has(p.id)) continue;
                if (strict && relevance(p.nameEn ?? '', keyword) < 1) continue;
                candidates.set(p.id, p);
                matching++;
            }
            if (res.products.length === 0 || page >= res.totalPages) break;
        }

        // 2) Sort ourselves (CJ's own order isn't strict), then keep the best.
        const num = (v: unknown) => toNumber(v) ?? 0;
        const price = (p: CjListProduct) => toNumber(p.nowPrice) ?? toNumber(p.sellPrice) ?? Number.MAX_VALUE;
        const sorted = [...candidates.values()];
        if (input.sortBy === 'cheapest') sorted.sort((a, b) => price(a) - price(b));
        else if (input.sortBy === 'most-stock') sorted.sort((a, b) => num(b.warehouseInventoryNum) - num(a.warehouseInventoryNum));
        else if ((input.sortBy ?? 'popular') === 'popular') sorted.sort((a, b) => num(b.listedNum) - num(a.listedNum));

        // 3) Charge and save one row per product.
        let rank = 0;
        for (const p of sorted.slice(0, maxPer)) {
            if (stopped || !(await chargeOne())) break;
            rank++;
            const f = toFound(p);
            const money = pricing(f.price, markup);
            const row: FindRow = {
                mode: 'find',
                keyword,
                rank,
                productId: f.pid,
                name: f.name,
                sku: f.sku,
                image: f.image,
                url: f.url,
                cost: f.price,
                suggestedRetail: money.retail,
                margin: money.margin,
                marginPercent: money.marginPercent,
                storesSelling: f.storesSelling,
                stock: f.stockInCountry,
                country,
                deliveryDays: f.deliveryDays,
                freeShipping: f.freeShipping,
                category: p.threeCategoryName ?? p.twoCategoryName ?? null,
            };
            rows.push(row);
            await Actor.pushData(row);
        }
        log.info(`"${keyword}": ${rank} product(s)${strict ? ' (names containing every keyword word)' : ''}`);
    }

    await store.setValue('REPORT', renderFindReport({ generatedAt, country, markup, keywords, rows, showPoweredBy }), { contentType: 'text/html; charset=utf-8' });
    const summary = {
        mode,
        generatedAt,
        country,
        markup,
        keywords: keywords.map((k) => {
            const list = rows.filter((r) => r.keyword === k);
            return { keyword: k, found: list.length, top3: list.slice(0, 3).map((r) => ({ name: r.name, cost: r.cost, storesSelling: r.storesSelling, url: r.url })) };
        }),
        productsFound: rows.length,
        cjRequests: cj.requests,
        reportUrl: store.getPublicUrl('REPORT'),
    };
    await store.setValue('SUMMARY', summary);
    await Actor.exit(`Found ${rows.length} product(s) for ${keywords.length} keyword(s).`);
} else {
    // ---------------- WATCH MODE ----------------
    const settings: Settings = {
        country,
        priceIncreasePercent: Math.max(0, input.priceIncreasePercent ?? 5),
        lowStock: Math.max(0, input.lowStock ?? 20),
    };
    const maxProducts = Math.max(1, Math.min(input.maxProducts ?? 200, 2000));
    const monitorId = (input.monitorId?.trim() || 'default').replace(/[^a-zA-Z0-9_.-]/g, '-').slice(0, 100);
    const refs = new Map<string, ProductRef>();
    const invalid: string[] = [];
    /** Names from My Products, used when a product has been removed and CJ no longer returns its details. */
    const knownNames = new Map<string, { name?: string; sku?: string; image?: string }>();

    for (const raw of input.products ?? []) {
        const ref = parseProductRef(raw);
        if (ref) refs.set(refLabel(ref), ref);
        else if (raw.trim()) invalid.push(raw.trim());
    }
    if (input.watchMyProducts ?? true) {
        try {
            const mine = await listMyProducts(cj, maxProducts);
            for (const p of mine) {
                refs.set(p.productId, { pid: p.productId });
                knownNames.set(p.productId, { name: p.nameEn, sku: p.sku, image: p.bigImage });
            }
            log.info(`Read ${mine.length} product(s) from "My Products" in your CJ account.`);
        } catch (err) {
            log.warning(`Could not read "My Products": ${(err as Error).message}`);
        }
    }
    if (invalid.length) log.warning(`Not recognized as CJ products (use a CJ product link, product ID or SKU): ${invalid.join(', ')}`);
    if (refs.size === 0) {
        await Actor.fail('No products to watch. Add CJ product links, IDs or SKUs, or add products to "My Products" in your CJ account.');
    }

    const baselineKey = `watch-${monitorId}`;
    const previous = (await stateStore.getValue<Baseline>(baselineKey)) ?? null;
    const prevSnaps = previous && previous.country === country ? previous.snapshots : {};
    const nextSnaps: Record<string, Snapshot> = { ...prevSnaps };
    const aliases: Record<string, string> = { ...(previous?.aliases ?? {}) };
    const rows: WatchRow[] = [];
    const errors: { product: string; error: string }[] = [];

    for (const [label, ref] of [...refs.entries()].slice(0, maxProducts)) {
        if (stopped || !(await chargeOne())) break;
        let cur: Snapshot | null = null;
        try {
            const r = await getProduct(cj, ref, countryParam);
            if (r.code === 200 && r.data) {
                let inventory = null;
                try {
                    inventory = await getInventory(cj, r.data.pid);
                } catch (err) {
                    log.debug(`Stock request failed for ${r.data.pid}: ${(err as Error).message}`);
                }
                cur = snapshot(r.data, country, inventory);
            } else if (!(r.code === 200 || REMOVED_CODES.includes(r.code) || /not\s*(exist|found)|removed|off.?shelf|下架|不存在/i.test(r.message ?? ''))) {
                throw new CjError(r.message || `CJ error ${r.code}`, r.code, null);
            }
        } catch (err) {
            errors.push({ product: label, error: (err as Error).message });
            log.warning(`Could not check ${label}: ${(err as Error).message}`);
            continue;
        }

        const key = cur?.pid ?? aliases[label] ?? ('pid' in ref ? ref.pid : label);
        if (cur && label !== cur.pid) aliases[label] = cur.pid;
        const prev = prevSnaps[key] ?? null;
        const changes: Change[] = compare(prev, cur, settings);
        const problems = changes.filter((c) => c.isProblem);

        let replacements: Replacement[] = [];
        if (problems.length && (input.findReplacements ?? true) && !stopped) {
            const fullName = cur?.name ?? prev?.name ?? knownNames.get(key)?.name ?? '';
            // Try the main words first, then a shorter phrase; stop at the first relevant results.
            const queries = [...new Set([replacementQuery(fullName, 4), replacementQuery(fullName, 2)])].filter(Boolean);
            for (const q of queries) {
                try {
                    const res = await searchProducts(cj, { keyWord: q, countryCode: countryParam, orderBy: 1, sort: 'desc', page: 1, size: 40 });
                    replacements = rankReplacements(res.products, key, cur?.price ?? prev?.price ?? null, settings.lowStock, Math.max(1, Math.min(input.replacementsPerProblem ?? 3, 10)), fullName);
                } catch (err) {
                    log.debug(`Replacement search failed for ${key}: ${(err as Error).message}`);
                }
                if (replacements.length) break;
            }
        }

        const known = knownNames.get(key);
        const name = cur?.name ?? prev?.name ?? known?.name ?? label;
        const row: WatchRow = {
            mode: 'watch',
            productId: key,
            sku: cur?.sku ?? prev?.sku ?? known?.sku ?? null,
            name,
            image: cur?.image ?? prev?.image ?? known?.image ?? null,
            url: productUrl(key, name),
            status: problems.length ? 'problem' : 'ok',
            problems: problems.map((p) => p.type as ProblemType),
            changes,
            onSale: cur?.onSale ?? false,
            price: cur?.price ?? null,
            previousPrice: prev?.price ?? null,
            stock: cur?.stock ?? null,
            previousStock: prev?.stock ?? null,
            country,
            variants: cur ? Object.keys(cur.variants).length : null,
            replacements,
            checkedAt: new Date().toISOString(),
        };
        rows.push(row);
        await Actor.pushData(row);
        if (cur) nextSnaps[key] = cur;
        else delete nextSnaps[key];
        log.info(`${problems.length ? '⚠' : '✓'} ${name}${problems.length ? `: ${problems.map((p) => p.message).join(' ')}` : ''}`);
    }

    await stateStore.setValue(baselineKey, { monitorId, updatedAt: generatedAt, country, snapshots: nextSnaps, aliases } satisfies Baseline);

    const problemRows = rows.filter((r) => r.status === 'problem');
    const countBy = (t: string) => problemRows.filter((r) => r.problems.includes(t as never)).length;
    await store.setValue(
        'REPORT',
        renderWatchReport({ generatedAt, country, settings, monitorId, rows, errors, firstRun: !previous, showPoweredBy }),
        { contentType: 'text/html; charset=utf-8' },
    );
    const summary = {
        mode,
        monitorId,
        generatedAt,
        country,
        firstRun: !previous,
        productsChecked: rows.length,
        productsWithProblems: problemRows.length,
        problemsByType: {
            removed: countBy('removed'),
            notOnSale: countBy('not-on-sale'),
            outOfStock: countBy('out-of-stock'),
            lowStock: countBy('low-stock'),
            priceIncrease: countBy('price-increase'),
        },
        replacementsFound: problemRows.reduce((n, r) => n + r.replacements.length, 0),
        problems: problemRows.map((r) => ({
            productId: r.productId,
            name: r.name,
            url: r.url,
            problems: r.changes.filter((c) => c.isProblem).map((c) => c.message),
            bestReplacement: r.replacements[0] ? { name: r.replacements[0].name, price: r.replacements[0].price, url: r.replacements[0].url } : null,
        })),
        errors,
        cjRequests: cj.requests,
        reportUrl: store.getPublicUrl('REPORT'),
    };
    await store.setValue('SUMMARY', summary);
    const msg = `Checked ${rows.length} product(s): ${problemRows.length} with problems, ${summary.replacementsFound} replacement(s) suggested.`;
    log.info(msg);
    if (rows.length === 0) await Actor.fail(`Nothing could be checked. ${errors[0]?.error ?? ''}`);
    else await Actor.exit(msg);
}
