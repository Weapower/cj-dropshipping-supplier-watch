import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, parseProductRef, pricing, rankReplacements, replacementQuery, snapshot, toNumber } from '../logic.js';
import type { CjProductDetail } from '../cj.js';

const detail = (price: number, usStock: number, status = '3'): CjProductDetail => ({
    pid: 'PID-1234567890',
    productNameEn: 'Portable Neck Fan Bladeless USB Rechargeable',
    productSku: 'CJXX123',
    status,
    variants: [
        { vid: 'V1', variantKey: 'White', variantSellPrice: price, inventories: [{ countryCode: 'US', totalInventory: usStock }, { countryCode: 'CN', totalInventory: 5000 }] },
        { vid: 'V2', variantKey: 'Black', variantSellPrice: price + 1, inventories: [{ countryCode: 'US', totalInventory: 0 }] },
    ],
});
const s = { country: 'US', priceIncreasePercent: 5, lowStock: 20 };

test('parses product references', () => {
    assert.deepEqual(parseProductRef('https://cjdropshipping.com/product/neck-fan-p-1A2B3C4D-5E6F-7890.html'), { pid: '1A2B3C4D-5E6F-7890' });
    assert.deepEqual(parseProductRef('CJxx123'), { productSku: 'CJXX123' });
    assert.deepEqual(parseProductRef('CJXX123-White'), { variantSku: 'CJXX123-White' });
    assert.deepEqual(parseProductRef('1550123456789012345'), { pid: '1550123456789012345' });
    assert.equal(parseProductRef('https://example.com/whatever'), null);
    assert.equal(parseProductRef('neck fan'), null);
});

test('snapshot sums stock for the chosen country and takes the lowest price', () => {
    const snap = snapshot(detail(10, 120), 'US');
    assert.equal(snap.stock, 120);
    assert.equal(snap.price, 10);
    assert.equal(snapshot(detail(10, 120), 'ANY').stock, 5120);
    assert.equal(toNumber('0.97-4.08'), 0.97);
});

test('first run reports absolute problems only', () => {
    const c = compare(null, snapshot(detail(10, 5), 'US'), s);
    assert.deepEqual(c.map((x) => x.type), ['new', 'low-stock']);
});

test('detects price increase, stock-out, removal and recoveries', () => {
    const before = snapshot(detail(10, 120), 'US');
    const up = compare(before, snapshot(detail(11, 120), 'US'), s);
    assert.equal(up.find((x) => x.type === 'price-increase')?.message, 'Price up 10% (White: $10.00 → $11.00).');
    assert.ok(compare(before, snapshot(detail(10.3, 120), 'US'), s).every((x) => x.type !== 'price-increase'), '3% is under the 5% threshold');
    assert.equal(compare(before, snapshot(detail(9, 120), 'US'), s)[0].type, 'price-decrease');
    assert.equal(compare(before, snapshot(detail(10, 0), 'US'), s)[0].type, 'out-of-stock');
    assert.equal(compare(before, snapshot(detail(10, 120, '4'), 'US'), s)[0].type, 'not-on-sale');
    assert.equal(compare(before, null, s)[0].type, 'removed');
    assert.equal(compare(snapshot(detail(10, 0), 'US'), snapshot(detail(10, 90), 'US'), s)[0].type, 'back-in-stock');
});

test('replacements: excludes the product itself, prefers similar price and popularity', () => {
    const list = [
        { id: 'PID-1234567890', nameEn: 'same', sellPrice: '9', listedNum: 999, warehouseInventoryNum: 500 },
        { id: 'A', nameEn: 'pricey', sellPrice: '30', listedNum: 900, warehouseInventoryNum: 500 },
        { id: 'B', nameEn: 'cheap popular', sellPrice: '9.50', listedNum: 400, warehouseInventoryNum: 300 },
        { id: 'C', nameEn: 'cheap no stock', sellPrice: '8', listedNum: 800, warehouseInventoryNum: 3 },
        { id: 'D', nameEn: 'cheap less popular', sellPrice: '10.50', listedNum: 50, warehouseInventoryNum: 100 },
    ];
    assert.deepEqual(rankReplacements(list, 'PID-1234567890', 10, 20, 3).map((r) => r.pid), ['B', 'D', 'A']);
    assert.match(rankReplacements(list, 'PID-1234567890', 10, 20, 1)[0].url, /^https:\/\/cjdropshipping\.com\/product\/.+-p-B\.html\?token=/);
});

test('helpers', () => {
    assert.equal(replacementQuery('2024 New Portable Neck Fan for Women, USB Rechargeable'), 'neck fan');
    assert.deepEqual(pricing(4.2, 2.5), { retail: 10.99, margin: 6.79, marginPercent: 61.8 });
    assert.deepEqual(pricing(null, 2.5), { retail: null, margin: null, marginPercent: null });
});

test('keyword relevance filters off-topic products', async () => {
    const { relevance } = await import('../logic.js');
    assert.equal(relevance('Spine Bending Posture Corrector Belt', 'posture corrector'), 1);
    assert.equal(relevance('Dark Spot Corrector Cream', 'posture corrector'), 0.5);
    assert.equal(relevance('Neck Fans Rechargeable', 'neck fan'), 1);
});

test('stock comes from the inventory endpoint, and unknown stock raises no alarm', () => {
    const noInv: CjProductDetail = { pid: 'X1', productNameEn: 'Spine Posture Corrector', status: '3', variants: [{ vid: 'A', variantSellPrice: 4.56 }, { vid: 'B', variantSellPrice: 4.9 }] };
    const inv = { byCountry: { US: 443, CN: 9000 }, byVid: { A: { US: 400 }, B: { US: 43, CN: 10 } } };
    assert.equal(snapshot(noInv, 'US', inv).stock, 443);
    assert.equal(snapshot(noInv, 'ANY', inv).stock, 453);
    assert.equal(snapshot(noInv, 'US', { byCountry: { US: 120 }, byVid: {} }).stock, 120);
    const unknown = snapshot(noInv, 'US', null);
    assert.equal(unknown.stock, null);
    assert.deepEqual(compare(null, unknown, s).map((c) => c.type), ['new']);
});

test('unrelated replacements are dropped instead of shown', () => {
    const list = [
        { id: 'C1', nameEn: 'Foldable Car Windshield Sun Shade Umbrella', sellPrice: '2.66', listedNum: 900, warehouseInventoryNum: 5000 },
        { id: 'C2', nameEn: 'No Cover Twist Cup Travel Portable Cup', sellPrice: '6', listedNum: 800, warehouseInventoryNum: 5000 },
        { id: 'D1', nameEn: 'Foldable Dish Cover Food Protector Mesh', sellPrice: '3', listedNum: 100, warehouseInventoryNum: 300 },
    ];
    assert.deepEqual(rankReplacements(list, 'X', 4, 20, 3, 'Dish Cover').map((r) => r.pid), ['D1']);
    assert.deepEqual(rankReplacements(list.slice(0, 1), 'X', 4, 20, 3, 'Dish Cover'), []);
});

test('words match as whole words only', async () => {
    const { hasWord, isSimilar } = await import('../logic.js');
    assert.equal(hasWord('Foldable Dishcloth Shelf', 'dish'), false);
    assert.equal(hasWord('Dish Cover Mesh', 'dish'), true);
    assert.equal(hasWord('Neck Fans Rechargeable', 'fan'), true);
    assert.equal(hasWord('Kitchen Dishes Rack', 'dish'), true);
    assert.equal(isSimilar('Foldable Dishcloth Shelf', 'Insulation Dish Cover Foldable'), false);
    assert.equal(isSimilar('Mini Mops Squeeze Mop', 'Clean Ultrasonic Cleaner Portable'), false);
    assert.equal(isSimilar('Portable Ultrasonic Cleaner Jewelry', 'Clean Ultrasonic Cleaner Portable'), true);
});

test('replacement matching on real CJ cases from a live run', async () => {
    const { isSimilar } = await import('../logic.js');
    const cases: [string, string, boolean][] = [
        ['No Cover Twist Cup Travel Portable Cup Double Insulation Tumbler Straw', 'Insulation Dish Cover Foldable Japanese-style Dust And Fly Protection', false],
        ['Foldable Car Windshield Sun Shade Umbrella UV Protection Heat Insulation Parasol', 'Insulation Dish Cover Foldable Japanese-style Dust And Fly Protection', false],
        ['Household Food Cover Summer New Arrival Foldable Fly-Proof Dish Cover Dustproof Food Cover', 'Insulation Dish Cover Foldable Japanese-style Dust And Fly Protection', true],
        ['3D LED Moon Night Light Wireless Magnetic Levitating Floating Ball Lamp', 'LED sensor light bar', false],
        ['Women Eye Shadow Brush Cleaning Tool Portable Electric Makeup Brush Cleaner Machine', 'Clean Ultrasonic Cleaner Portable 45000Hz High-Frequency Vibration Cleaning Machine', false],
        ['Mobile Phone Screen Cleaner Artifact Storage Portable Computer Screen Cleaner Set', 'Clean Ultrasonic Cleaner Portable 45000Hz High-Frequency Vibration Cleaning Machine', false],
        ['Pocket Robot Intelligent Support GPT With Camera', 'Intelligent Pocket Folding KeyboardTravel Edition', false],
        ['Retro Cross Titanium Steel Necklaces For Men And Women', 'Feather Titanium Steel Retro Bracelet', false],
        ['470ML Olive Oil Sprayer Dispenser For Cooking BBQ', 'Geek Chef Air Fryer 10QT, Countertop Toaster Oven Combo', false],
        ['SENBONO Men Smart Watch Round Big Screen Wireless Dial Answer Call Fitness Tracker', 'New K9 Smart Watch 1.39 Round Screen Encoder True Screw Clip', true],
        ['Computer Chair Home Office Gaming', "Men's Computer Home Comfort Ergonomic Dormitory Gaming Seat Swivel Chair", true],
        ['Air Fryer Smart Touch Home Electric Fryer', 'Geek Chef Air Fryer 10QT, Countertop Toaster Oven Combo', true],
        ['Plum Chef Portable Espresso Machine, 15Bar Pump Pressure Wireless Travel Coffee Maker', 'Geek Chef Espresso Machine, 20 Bar Espresso Machine With Milk Frother', true],
        ['LED Water Ripple Ambient Night Light USB Rotating Projection Crystal Table Lamp', 'Nordic Crystal Lamp USB Table Lamps Bedroom Touch Dimming Atmosphere Diamond Night Light', true],
        // Second live run (build with update 6)
        ['Mini Mops Floor Cleaning Sponge Squeeze Mop Household Cleaning Tools Home Car Portable Wiper Glass Screen Desk Cleaner Mop', 'Clean Ultrasonic Cleaner Portable 45000Hz High-Frequency Vibration Cleaning Machine Jewelry Glasses Watch Cleaning', false],
        ['Women Eye Shadow Brush Cleaning Tool Portable Electric Makeup Brush Cleaner Machine With USB Charging Automatic Cosmetic Brush', 'Clean Ultrasonic Cleaner Portable 45000Hz High-Frequency Vibration Cleaning Machine Jewelry Glasses Watch Cleaning', false],
        ['Ultrasonic Cleaning Machine High Frequency Vibration Jewelry Cleaner', 'Clean Ultrasonic Cleaner Portable 45000Hz High-Frequency Vibration Cleaning Machine Jewelry Glasses Watch Cleaning', true],
        ['470ML Olive Oil Sprayer Dispenser For Cooking BBQ 2 In 1 Glass Oil Vinegar Soy Sauce Spray Kitchen Oil Bottle For Air Fryer', 'Geek Chef Air Fryer 10QT, Countertop Toaster Oven, 4 Slice Toaster Air Fryer Oven Warm, Broil, Toast, Bake', false],
        ['New Intelligent G Shaped LED Lamp Bluetooth Speake Wireless Charger Atmosphere Lamp App Control For Bedroom Home Decor', 'Nordic Crystal Lamp USB Table Lamps Bedroom Touch Dimming Atmosphere Diamond Night Light Rose Projector Lamp Decor', false],
        ['Pull Out Spice Rack Organizer For Cabinet, 2 Tier Slide Out Spice Rack Organizer, Heavy Duty Metal', 'Metal Arched Kitchen Pantry Cabinet,Arched Storage Cabinet,Arch Bookcase With Doors&Adjustable Shelves&Handles', false],
        ['4Tier Wire Shelving Rack Metal Storage Shelf Unit For Laundry Bathroom Kitchen Pantry Closet', 'Metal Arched Kitchen Pantry Cabinet,Arched Storage Cabinet,Arch Bookcase With Doors&Adjustable Shelves&Handles', false],
        ['Diamond inlaid zircon titanium steel bracelet', 'Feather Titanium Steel Retro Bracelet', true],
        ['Simple Office Chair Computer Chair Home Study Chair', "Men's Computer Home Comfort Ergonomic Dormitory Gaming Seat Swivel Chair", true],
    ];
    for (const [candidate, original, expected] of cases) assert.equal(isSimilar(candidate, original), expected, `${candidate} vs ${original}`);
});
