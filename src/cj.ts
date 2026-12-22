/**
 * Minimal client for the official CJdropshipping API 2.0.
 * CJ allows about one request per second, so every call goes through one throttled queue.
 */
import { createHash } from 'node:crypto';

export interface CjEnvelope<T> {
    code: number;
    result: boolean;
    message: string;
    data: T;
}

export class CjError extends Error {
    constructor(
        message: string,
        readonly code: number | null,
        readonly httpStatus: number | null,
    ) {
        super(message);
    }
}

export interface TokenCache {
    get(key: string): Promise<{ accessToken: string; expiresAt: number } | null>;
    set(key: string, value: { accessToken: string; expiresAt: number }): Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class CjClient {
    private token: string | null = null;
    private nextSlot = 0;
    requests = 0;

    constructor(
        private readonly apiKey: string,
        private readonly base: string,
        private readonly cache: TokenCache | null,
        private readonly minIntervalMs = 1100,
    ) {}

    private cacheKey(): string {
        return `token-${createHash('sha256').update(this.apiKey).digest('hex').slice(0, 24)}`;
    }

    /** Waits for this request's turn so calls stay under CJ's rate limit. */
    private async throttle(): Promise<void> {
        const now = Date.now();
        const wait = Math.max(0, this.nextSlot - now);
        this.nextSlot = Math.max(now, this.nextSlot) + this.minIntervalMs;
        if (wait > 0) await sleep(wait);
    }

    private async raw<T>(method: 'GET' | 'POST', path: string, params: Record<string, unknown>, withToken: boolean): Promise<CjEnvelope<T>> {
        let url = `${this.base}${path}`;
        const init: RequestInit = { method, headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30_000) };
        if (withToken && this.token) (init.headers as Record<string, string>)['CJ-Access-Token'] = this.token;
        if (method === 'GET') {
            const qs = new URLSearchParams();
            for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
            const q = qs.toString();
            if (q) url += `?${q}`;
        } else {
            init.body = JSON.stringify(params);
        }

        for (let attempt = 0; ; attempt++) {
            await this.throttle();
            this.requests++;
            let res: Response;
            try {
                res = await fetch(url, init);
            } catch (err) {
                if (attempt < 2) continue;
                throw new CjError(`Network error calling CJ: ${(err as Error).message}`, null, null);
            }
            const text = await res.text();
            let body: CjEnvelope<T> | null = null;
            try {
                body = JSON.parse(text) as CjEnvelope<T>;
            } catch {
                /* not JSON */
            }
            const tooFast = res.status === 429 || (body && [402, 406, 429, 1600200].includes(body.code));
            if (tooFast && attempt < 3) {
                await sleep(2000 * (attempt + 1));
                continue;
            }
            if (!body) throw new CjError(`CJ returned HTTP ${res.status}`, null, res.status);
            return body;
        }
    }

    async authenticate(): Promise<void> {
        const key = this.cacheKey();
        const cached = await this.cache?.get(key);
        if (cached && cached.expiresAt > Date.now() + 86_400_000) {
            this.token = cached.accessToken;
            return;
        }
        const r = await this.raw<{ accessToken: string; accessTokenExpiryDate?: string }>('POST', '/authentication/getAccessToken', { apiKey: this.apiKey }, false);
        if (r.code !== 200 || !r.data?.accessToken) {
            throw new CjError(`CJ refused the API key: ${r.message || 'unknown error'}. Check the key in My CJ > Authorization > API.`, r.code, null);
        }
        this.token = r.data.accessToken;
        const parsed = r.data.accessTokenExpiryDate ? Date.parse(r.data.accessTokenExpiryDate) : NaN;
        const expiresAt = Number.isFinite(parsed) ? parsed : Date.now() + 170 * 86_400_000;
        await this.cache?.set(key, { accessToken: this.token, expiresAt });
    }

    /** Calls an endpoint; re-authenticates once if CJ says the token is no longer valid. */
    async call<T>(method: 'GET' | 'POST', path: string, params: Record<string, unknown> = {}): Promise<CjEnvelope<T>> {
        if (!this.token) await this.authenticate();
        let r = await this.raw<T>(method, path, params, true);
        if (r.code !== 200 && /token/i.test(r.message ?? '')) {
            this.token = null;
            await this.cache?.set(this.cacheKey(), { accessToken: '', expiresAt: 0 });
            await this.authenticate();
            r = await this.raw<T>(method, path, params, true);
        }
        return r;
    }
}

// ---------- Typed endpoints ----------

export interface CjInventory {
    countryCode?: string;
    totalInventory?: number;
    cjInventory?: number;
    factoryInventory?: number;
}

export interface CjVariant {
    vid: string;
    variantSku?: string;
    variantKey?: string;
    variantNameEn?: string;
    variantSellPrice?: number | string;
    inventories?: CjInventory[];
}

export interface CjProductDetail {
    pid: string;
    productNameEn?: string;
    productSku?: string;
    bigImage?: string;
    sellPrice?: number | string;
    suggestSellPrice?: string;
    listedNum?: number;
    status?: string;
    categoryName?: string;
    variants?: CjVariant[];
}

export interface CjListProduct {
    id: string;
    nameEn?: string;
    sku?: string;
    bigImage?: string;
    sellPrice?: string;
    nowPrice?: string;
    listedNum?: number;
    warehouseInventoryNum?: number;
    deliveryCycle?: string;
    addMarkStatus?: number;
    threeCategoryName?: string;
    twoCategoryName?: string;
    supplierName?: string;
}

export interface CjMyProduct {
    productId: string;
    nameEn?: string;
    sku?: string;
    bigImage?: string;
    sellPrice?: string;
}

export type ProductRef = { pid: string } | { productSku: string } | { variantSku: string };

export async function getProduct(cj: CjClient, ref: ProductRef, countryCode?: string): Promise<CjEnvelope<CjProductDetail | null>> {
    return cj.call<CjProductDetail | null>('GET', '/product/query', { ...ref, countryCode });
}

export interface SearchOptions {
    keyWord?: string;
    countryCode?: string;
    startSellPrice?: number;
    endSellPrice?: number;
    orderBy?: number;
    sort?: 'asc' | 'desc';
    page?: number;
    size?: number;
}

export async function searchProducts(cj: CjClient, opts: SearchOptions): Promise<{ products: CjListProduct[]; totalPages: number }> {
    const r = await cj.call<{ totalPages?: number; content?: { productList?: CjListProduct[] }[] }>('GET', '/product/listV2', {
        ...opts,
        features: 'enable_category',
    });
    if (r.code !== 200) throw new CjError(`Product search failed: ${r.message}`, r.code, null);
    const products = (r.data?.content ?? []).flatMap((c) => c.productList ?? []);
    return { products, totalPages: r.data?.totalPages ?? 1 };
}

export async function listMyProducts(cj: CjClient, maxProducts: number): Promise<CjMyProduct[]> {
    const out: CjMyProduct[] = [];
    for (let page = 1; out.length < maxProducts; page++) {
        const r = await cj.call<{ totalPages?: number; content?: CjMyProduct[] }>('GET', '/product/myProduct/query', { pageNum: page, pageSize: 100 });
        if (r.code !== 200) throw new CjError(`Could not read "My Products": ${r.message}`, r.code, null);
        const items = r.data?.content ?? [];
        out.push(...items);
        const totalPages = r.data?.totalPages ?? 1;
        if (items.length === 0 || page >= totalPages) break;
    }
    // The same product can appear once per variant: keep one entry per product.
    const seen = new Set<string>();
    return out.filter((p) => p.productId && !seen.has(p.productId) && seen.add(p.productId)).slice(0, maxProducts);
}

/** Stock per country, for the whole product and per variant, from the dedicated inventory endpoint. */
export interface Inventory {
    byCountry: Record<string, number>;
    byVid: Record<string, Record<string, number>>;
}

export async function getInventory(cj: CjClient, pid: string): Promise<Inventory | null> {
    const r = await cj.call<{
        inventories?: { countryCode?: string; totalInventoryNum?: number | string }[];
        variantInventories?: { vid?: string; inventory?: { countryCode?: string; totalInventory?: number | string }[] }[];
    }>('GET', '/product/stock/getInventoryByPid', { pid });
    if (r.code !== 200 || !r.data) return null;
    const n = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);
    const byCountry: Record<string, number> = {};
    for (const i of r.data.inventories ?? []) {
        const c = (i.countryCode ?? '').toUpperCase();
        if (c) byCountry[c] = (byCountry[c] ?? 0) + n(i.totalInventoryNum);
    }
    const byVid: Record<string, Record<string, number>> = {};
    for (const v of r.data.variantInventories ?? []) {
        if (!v.vid) continue;
        const map: Record<string, number> = {};
        for (const i of v.inventory ?? []) {
            const c = (i.countryCode ?? '').toUpperCase();
            if (c) map[c] = (map[c] ?? 0) + n(i.totalInventory);
        }
        byVid[v.vid] = map;
    }
    return { byCountry, byVid };
}

/** CJ codes meaning the product no longer exists or was taken off the shelves. */
export const REMOVED_CODES = [1602001, 1602002];
