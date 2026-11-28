var assert = require('node:assert/strict');
var test = require('node:test');
var invoice = require('../lib/invoice');
var orders = require('../lib/orders');
var pricing = require('../lib/pricing');

function billedOrder(items, coupon) {
  var totals = pricing.computeTotals(items, coupon);
  return orders.add({ nextOrderId: 1, orders: [] }, {
    date: '2026-11-28',
    items: items,
    coupon: coupon,
    subtotal: totals.subtotal,
    discount: totals.discount,
    tax: totals.tax,
    total: totals.total
  });
}

test('invoice reconciles with the billed GST and total for rice with capped SAVE10', function () {
  var order = billedOrder([{ name: 'Rice', hsn: '1006', price: 640, qty: 3 }], 'SAVE10');
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.total, 1858.50);
  assert.equal(order.tax, 88.50);
  assert.deepEqual(
    [figures.total, figures.tax, figures.discount, figures.cgst, figures.sgst],
    [1858.50, 88.50, 150, 44.25, 44.25]
  );
  assert.equal(figures.rows[0].gstPercent, 5);
  assert.equal(figures.rows[0].lineTax, 88.50);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice agrees with the billed total for a full-rate item without a coupon', function () {
  var order = billedOrder([{ name: 'Tea', sku: 'TEA', hsn: '0902', price: 100, qty: 2 }]);

  assert.equal(order.total, 236);
  assert.deepEqual(invoice.computeInvoiceFigures(order), {
    subtotal: 200,
    discount: 0,
    tax: 36,
    cgst: 18,
    sgst: 18,
    total: 236,
    rows: [
      { name: 'Tea', sku: 'TEA', hsn: '0902', qty: 2, price: 100, gstPercent: 18, line: 200, lineTax: 36 }
    ]
  });
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice uses the billed 5%, 12%, and 18% GST slabs for HSN-only lines', function () {
  var order = billedOrder([
    { name: 'Rice', hsn: '1006', price: 100, qty: 1 },
    { name: 'Ghee', hsn: '0405', price: 100, qty: 1 },
    { name: 'Tea', hsn: '0902', price: 100, qty: 1 }
  ]);
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.tax, 35);
  assert.equal(order.total, 335);
  assert.equal(figures.tax, 35);
  assert.equal(figures.cgst, 17.5);
  assert.equal(figures.sgst, 17.5);
  assert.equal(figures.total, 335);
  assert.deepEqual(figures.rows.map(function (row) {
    return [row.hsn, row.gstPercent, row.lineTax];
  }), [['1006', 5, 5], ['0405', 12, 12], ['0902', 18, 18]]);

  var html = invoice.render(order);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">[^<]*35\.00<\/td>/);
  assert.match(html, /Invoice Total<\/td><td class="r">[^<]*335\.00<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('invoice caps SAVE10 and applies GST to the discounted amount', function () {
  var order = billedOrder([{ name: 'Tea', hsn: '0902', price: 2000, qty: 1 }], 'SAVE10');
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.discount, 150);
  assert.equal(order.tax, 333);
  assert.equal(order.total, 2183);
  assert.equal(figures.discount, 150);
  assert.equal(figures.tax, 333);
  assert.equal(figures.cgst, 166.5);
  assert.equal(figures.sgst, 166.5);
  assert.equal(figures.total, 2183);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice ignores an expired coupon that billing did not apply', function () {
  var order = {
    items: [{ name: 'Tea', price: 1000, qty: 1 }],
    coupon: 'DIWALI20',
    discount: 0,
    tax: 180,
    total: 1180
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.discount, 0);
  assert.equal(figures.total, 1180);
});

test('invoice preserves the billed discount after a coupon expires', function () {
  var order = {
    items: [{ name: 'Tea', hsn: '0902', price: 1000, qty: 1 }],
    coupon: 'DIWALI20',
    discount: 200,
    tax: 144,
    total: 944
  };
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.discount, 200);
  assert.equal(figures.rows[0].lineTax, 144);
  assert.equal(figures.tax, 144);
  assert.equal(figures.total, 944);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice accepts whole, decimal, and zero GST rates like billing', function () {
  var items = [
    { name: 'Whole percentage', price: 100, qty: 1, gstRate: 5 },
    { name: 'Decimal rate', price: 100, qty: 1, gstRate: 0.05 },
    { name: 'Zero rate', price: 100, qty: 1, gstRate: 0 }
  ];
  var figures = invoice.computeInvoiceFigures({ items: items });

  assert.equal(pricing.computeTotals(items).tax, 10);
  assert.deepEqual(figures.rows.map(function (row) {
    return [row.gstPercent, row.lineTax];
  }), [[5, 5], [5, 5], [0, 0]]);
  assert.equal(figures.tax, 10);
  assert.equal(figures.total, 310);
});

test('invoice sums rounded line GST and splits it like billing', function () {
  var order = billedOrder([
    { name: 'First item', price: 0.03, qty: 1 },
    { name: 'Second item', price: 0.03, qty: 1 }
  ]);
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.tax, 0.02);
  assert.equal(order.total, 0.08);
  assert.deepEqual(figures.rows.map(function (row) { return row.lineTax; }), [0.01, 0.01]);
  assert.equal(figures.tax, 0.02);
  assert.equal(figures.cgst, 0.01);
  assert.equal(figures.sgst, 0.01);
  assert.equal(figures.total, 0.08);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});
