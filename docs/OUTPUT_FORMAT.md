# CJ Dropshipping Supplier Watch: input and output format

Actor: `b.bouhacina/cj-dropshipping-supplier-watch`, version 1.0.
Field names are exact and stable; new fields may be added in future versions, existing ones will not be renamed.
Example values below are illustrative.

## 1. Input

```json
{
  "cjApiKey": "CJ1234567@api@xxxxxxxx",
  "mode": "watch",
  "watchMyProducts": true,
  "products": ["https://cjdropshipping.com/product/neck-fan-p-1234567890.html", "CJNF001"],
  "country": "ANY",
  "priceIncreasePercent": 5,
  "lowStock": 20,
  "findReplacements": true,
  "replacementsPerProblem": 3,
  "maxProducts": 200,
  "monitorId": "my-store",
  "keywords": ["posture corrector"],
  "maxResultsPerKeyword": 20,
  "sortBy": "popular",
  "strictMatch": true,
  "minPrice": 2,
  "maxPrice": 15,
  "markup": 2.5,
  "showPoweredBy": true
}
```

| Field | Type | Default | Meaning |
|---|---|---|---|
| `cjApiKey` | string (secret) | none | CJ API key (My CJ > Authorization > API). Without it, the run finishes successfully with setup instructions only. |
| `mode` | `watch` or `find` | `watch` | Watch your products, or find products for keywords. |
| `watchMyProducts` | boolean | true | Watch: read products from "My Products" in the CJ account. |
| `products` | string[] | none | Watch: CJ product links (`…-p-<pid>.html`), product IDs, product SKUs (`CJ…`) or variant SKUs (`CJ…-Black`). |
| `country` | string | `ANY` | Warehouse country for stock (`US`, `GB`, `DE`, `FR`, `ES`, `IT`, `PL`, `CZ`, `NL`, `BE`, `AU`, `CA`, `BR`, `MX`, `TH`, `ID`, `CN` or `ANY`). Also filters Find results. |
| `priceIncreasePercent` | integer 0–100 | 5 | Watch: flag cost increases at or above this %. |
| `lowStock` | integer | 20 | Watch: flag stock below this. Also the minimum stock for replacements. |
| `findReplacements` | boolean | true | Watch: search replacements for problem products. |
| `replacementsPerProblem` | integer 1–10 | 3 | Watch. |
| `maxProducts` | integer 1–2000 | 200 | Watch. |
| `monitorId` | string | `default` | Watch: runs with the same name are compared. |
| `keywords` | string[] | none | Find. |
| `maxResultsPerKeyword` | integer 1–500 | 20 | Find. |
| `sortBy` | `popular`, `cheapest`, `newest`, `most-stock` | `popular` | Find. `popular` = most stores selling it. Results are re-sorted by the Actor. |
| `strictMatch` | boolean | true | Find: keep only products whose name contains every word of the keyword (simple plurals accepted). |
| `minPrice`, `maxPrice` | number (USD) | none | Find: cost range. |
| `markup` | number 1–20 | 2.5 | Find: suggested retail = cost × markup, rounded to .99. |

## 2. Dataset items

### Watch mode: one item per product checked

| Field | Type | Meaning |
|---|---|---|
| `mode` | `"watch"` | |
| `productId` | string | CJ product ID (pid). |
| `sku` | string or null | CJ product SKU. |
| `name`, `image`, `url` | string | Name, main image, CJ product page. |
| `status` | `"ok"` or `"problem"` | |
| `problems` | string[] | Any of `removed`, `not-on-sale`, `out-of-stock`, `low-stock`, `price-increase`. |
| `changes` | object[] | `{ type, isProblem, message, before, after }`. Besides problems, `type` can be `price-decrease`, `back-in-stock` or `new` (first time this product was checked). |
| `onSale` | boolean | False when removed or off sale. |
| `price`, `previousPrice` | number or null | Cost in USD (cheapest variant) now and at the previous run. |
| `stock`, `previousStock` | integer or null | Units in the chosen country's warehouses (all variants), from CJ's inventory endpoint. `null` when CJ didn't return stock; no stock alert is raised then. |
| `country` | string | Country used. |
| `variants` | integer or null | Number of variants. |
| `replacements` | object[] | `{ pid, name, sku, price, stockInCountry, storesSelling, deliveryDays, freeShipping, image, url }`, best first. Empty when there's no problem. |
| `checkedAt` | string | ISO 8601. |

Rules: removed products are detected from CJ codes `1602001`/`1602002` (or an empty result); price changes are compared per variant (the largest move is reported); stock-outs, low stock, off-sale and removal are reported even on the first run.

### Find mode: one item per product found

| Field | Type | Meaning |
|---|---|---|
| `mode` | `"find"` | |
| `keyword`, `rank` | string, integer | Keyword and position (1 = best). |
| `productId`, `name`, `sku`, `image`, `url` | | Product identity and CJ page. |
| `cost` | number or null | CJ cost, USD. |
| `suggestedRetail`, `margin`, `marginPercent` | number or null | Selling price suggestion and margin (`margin / suggestedRetail`). |
| `storesSelling` | integer or null | Stores that listed it through CJ (popularity). |
| `stock` | integer or null | Stock in the chosen country. |
| `country` | string | |
| `deliveryDays` | string or null | CJ estimate, e.g. `"3-5"`. |
| `freeShipping` | boolean | |
| `category` | string or null | |

## 3. Key-value store records

### `SUMMARY` (watch mode)

```json
{
  "mode": "watch",
  "monitorId": "default",
  "generatedAt": "2026-12-22T14:07:36.000Z",
  "country": "US",
  "firstRun": false,
  "productsChecked": 3,
  "productsWithProblems": 2,
  "problemsByType": { "removed": 0, "notOnSale": 0, "outOfStock": 1, "lowStock": 0, "priceIncrease": 1 },
  "replacementsFound": 6,
  "problems": [
    {
      "productId": "P1",
      "name": "Portable Neck Fan Bladeless USB Rechargeable",
      "url": "https://cjdropshipping.com/product/...",
      "problems": ["Price up 12% (Default: $8.00 → $8.96)."],
      "bestReplacement": { "name": "Bladeless Neck Fan Hanging USB", "price": 7.4, "url": "https://cjdropshipping.com/product/..." }
    }
  ],
  "errors": [],
  "cjRequests": 6,
  "reportUrl": "https://api.apify.com/v2/key-value-stores/<storeId>/records/REPORT"
}
```

### `SUMMARY` (find mode)

`{ mode, generatedAt, country, markup, keywords: [{ keyword, found, top3: [{ name, cost, storesSelling, url }] }], productsFound, cjRequests, reportUrl }`

### `SUMMARY` without an API key

`{ setupNeeded: true, message, createAccountUrl }`

### `REPORT`

HTML report (content type `text/html`).

## 4. API

- Start a run: `POST https://api.apify.com/v2/acts/b.bouhacina~cj-dropshipping-supplier-watch/runs?token=<TOKEN>` with the input JSON.
- After a run: `GET https://api.apify.com/v2/actor-runs/<runId>/dataset/items?token=<TOKEN>` and `GET https://api.apify.com/v2/actor-runs/<runId>/key-value-store/records/SUMMARY?token=<TOKEN>`.

## 5. Pricing

Pay per event `product-processed`: once per product checked (watch) or found (find).
