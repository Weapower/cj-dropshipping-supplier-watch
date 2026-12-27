# CJ Dropshipping Supplier Watch: CJdropshipping Price, Stock & Product Finder

**Stop finding out about price hikes and stock-outs from angry customers.** Every day, CJ Dropshipping Supplier Watch checks the CJdropshipping products you sell. When something goes wrong, it tells you what changed and suggests 3 replacement products.

[![Run on Apify](https://img.shields.io/badge/Run%20on-Apify-97d700?style=for-the-badge)](https://apify.com/b.bouhacina/cj-dropshipping-supplier-watch?fpr=i6ouv)

Supplier prices change without warning. Products sell out in your warehouse country while your store still takes orders. Listings disappear. With dozens of products, nobody checks them all by hand every day.

## Two modes

### 1. Watch my products (run it daily)

For each product you sell, it checks:

| Alert | When |
|---|---|
| 🔺 **Price increase** | Any variant's cost rose by more than your threshold (default 5%) since the last run |
| 📦 **Out of stock / low stock** | Stock in **your warehouse country** (US, UK, Germany…) is zero or below your limit |
| ⛔ **Not on sale** | CJ took the product off sale |
| ❌ **Removed** | The product no longer exists on CJ |

**Then it fixes the problem for you:** for every product with a problem, it searches CJ for **3 replacement products**: similar, in stock in the same country, at a similar or lower cost, most popular first, with direct links.

It reads your products automatically from **My Products** in your CJ account, or from a list of CJ product links, IDs or SKUs.

### 2. Find winning products

Type a niche ("posture corrector", "pet hair remover") and get CJ products ranked by **how many stores already sell them**, with:

- cost, **suggested selling price and margin** (cost × your multiplier)
- stock in your warehouse country and delivery days
- free-shipping flag, category, image and a direct CJ link

## How to start

1. **Get your free CJ API key:** log in to CJdropshipping, open **My CJ > Authorization > API** and copy the **API Key**. No CJ account yet? [create one for free](https://www.cjdropshipping.com/register.html).
2. Open [CJ Dropshipping Supplier Watch on Apify](https://apify.com/b.bouhacina/cj-dropshipping-supplier-watch?fpr=i6ouv), paste the key (it's stored encrypted), choose your warehouse (**Any warehouse** if your products ship from China, or the country you ship from, like the United States) and click **Start**.
3. Open the **report** in the Output tab.
4. Click **Schedule** and run it **every day**. Connect Apify's email or Slack integration to get the summary automatically.

The first run saves your current prices. Price changes are reported from the second run on. Stock and removal problems are reported right away.

## Report

Each run produces a clear HTML report: products that need attention first, each with the reason ("Price up 12%: $8.00 → $8.96", "Out of stock in US warehouses") and its replacement suggestions, then everything that's fine.

## Use it from Claude, ChatGPT or Cursor (MCP)

You can run this Actor straight from your AI assistant through the official [Apify MCP server](https://mcp.apify.com/). The assistant starts the run, waits for it and reads the results for you.

1. No Apify account yet? [Create one for free](https://apify.com/?fpr=i6ouv) first.
2. Add this MCP server URL to your assistant (Claude: *Customize → Connectors → Add custom connector*; ChatGPT, Cursor and others: see the [setup page](https://mcp.apify.com/?tools=actors,docs,b.bouhacina/cj-dropshipping-supplier-watch)):

   ```text
   https://mcp.apify.com/?tools=actors,docs,b.bouhacina/cj-dropshipping-supplier-watch
   ```

3. Sign in with your Apify account when asked, then just ask, for example:

- *"Find winning CJ products for 'posture corrector' with cost, margin and number of stores selling"*
- *"Check my CJdropshipping products for price rises and stockouts and suggest replacements"*

Both modes need your CJ API key in the input, so the assistant will ask you for it. Only share it with an assistant you trust, and remember you can generate a new key in CJ at any time.

Runs use your own Apify account and are billed like any other run of this Actor.

## Output format (for developers and AI agents)

Watch mode: one dataset item per product checked:

```json
{
  "mode": "watch",
  "productId": "P1",
  "sku": "CJNF001",
  "name": "Portable Neck Fan Bladeless USB Rechargeable",
  "url": "https://cjdropshipping.com/product/portable-neck-fan-bladeless-usb-rechargeable-p-P1.html",
  "status": "problem",
  "problems": ["price-increase"],
  "changes": [{ "type": "price-increase", "isProblem": true, "message": "Price up 12% (Default: $8.00 → $8.96).", "before": 8, "after": 8.96 }],
  "onSale": true,
  "price": 8.96,
  "previousPrice": 8,
  "stock": 500,
  "previousStock": 500,
  "country": "US",
  "replacements": [{ "pid": "R1", "name": "Bladeless Neck Fan Hanging USB", "price": 7.4, "stockInCountry": 800, "storesSelling": 2300, "deliveryDays": "3-5", "freeShipping": true, "url": "https://cjdropshipping.com/product/..." }]
}
```

Find mode: one item per product found, with `keyword`, `rank`, `cost`, `suggestedRetail`, `margin`, `marginPercent`, `storesSelling`, `stock`, `deliveryDays`, `freeShipping`, `category` and `url`.

The **`SUMMARY`** record lists every problem with its best replacement, which is ideal for email, Slack or webhook alerts. Full reference with every field: [docs/OUTPUT_FORMAT.md](https://github.com/Weapower/cj-dropshipping-supplier-watch/blob/main/docs/OUTPUT_FORMAT.md)

## Speed and limits

- It uses the **official CJ API**, which allows about **one request per second**. Each product needs two requests (details and stock), so 100 products take about 4 minutes and 300 products about 11 minutes, plus one search per problem product.
- Delivery-time changes aren't tracked yet; delivery days are shown in Find mode and for replacements.
- Prices are CJ's product cost in USD, before shipping.

## FAQ

**Is my CJ API key safe?** It's stored in Apify's encrypted secret input and only sent to CJ's official API.

**Does it change anything in my CJ account or store?** No. It only reads data.

**Can I watch several stores?** Yes. Give each store its own **Watch list name** so their history stays separate.

## Run it locally

```bash
git clone https://github.com/Weapower/cj-dropshipping-supplier-watch
cd cj-dropshipping-supplier-watch
npm install
mkdir -p storage/key_value_stores/default
echo '{"cjApiKey":"YOUR_CJ_API_KEY","mode":"find","keywords":["posture corrector"]}' > storage/key_value_stores/default/INPUT.json
npm start
```

`npm test` runs the unit tests. By the maker of [Affiliate Spy](https://apify.com/b.bouhacina/affiliate-spy?fpr=i6ouv) and [Accessibility Regression Monitor](https://apify.com/b.bouhacina/accessibility-regression-monitor?fpr=i6ouv).

## License and disclosure

MIT. This is an independent tool, not affiliated with or endorsed by CJdropshipping. Links to Apify pages are Apify referral links; using them supports this project at no extra cost to you.
