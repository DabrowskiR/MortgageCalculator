const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

// Run the actual page's click handler without browser or package dependencies.
function calculate(overrides = {}) {
    const values = {
        amount: 300000, interest: 7.5, period: 300, rateType: 'equal',
        extraPayment: 500, extraPaymentEffect: 'shortenPeriod',
        extraPaymentStrategy: 'fixed', maxExtraPayment: 2000, ...overrides
    };
    const elements = new Map();
    function element(id) {
        if (!elements.has(id)) {
            elements.set(id, {
                value: String(values[id] ?? ''), textContent: '', innerHTML: '',
                style: {}, children: [], handlers: {},
                classList: { add() {}, remove() {}, contains() { return false; } },
                addEventListener(event, handler) { this.handlers[event] = handler; },
                appendChild(child) { this.children.push(child); },
                scrollIntoView() {}
            });
        }
        return elements.get(id);
    }
    const document = {
        body: element('body'),
        getElementById: element,
        createElement() { return { innerHTML: '' }; },
        querySelectorAll() { return []; },
        addEventListener(event, handler) {
            if (event === 'DOMContentLoaded') handler();
        }
    };
    vm.runInNewContext(script, {
        document, localStorage: { getItem() { return null; } },
        setTimeout(handler) { handler(); }
    });
    element('calculate').handlers.click();
    const rows = element('schedule-body').children.map(row =>
        [...row.innerHTML.matchAll(/<td>(.*?)<\/td>/g)].map(match =>
            Number(match[1].replace(/\s|PLN/g, '').replace(',', '.'))
        )
    );
    const savings = Number(element('info-savings').textContent
        .replace(/\s|PLN/g, '').replace(',', '.'));
    return { rows, savings };
}

function close(actual, expected, tolerance = 0.011) {
    assert.ok(Number.isFinite(actual), `Non-finite result: ${actual}`);
    assert.ok(Math.abs(actual - expected) < tolerance,
        `Expected ${expected}, received ${actual}`);
}

// Independent closed-form baseline, rather than a second amortization loop.
function baselineInterest(amount, monthlyRate, months, paidMonths, rateType) {
    const count = Math.min(months, paidMonths);
    if (rateType === 'decreasing') {
        return monthlyRate * (count * amount - amount / months * count * (count - 1) / 2);
    }
    const factor = (1 + monthlyRate) ** months;
    const payment = amount * monthlyRate * factor / (factor - 1);
    const growth = (1 + monthlyRate) ** count;
    const balance = amount * growth - payment * (growth - 1) / monthlyRate;
    return count * payment - (amount - balance);
}

test('decreasing installments: hand-calculated savings exclude future interest', () => {
    const { rows, savings } = calculate({
        amount: 1200, interest: 12, period: 12,
        rateType: 'decreasing', extraPayment: 100
    });
    assert.deepEqual(rows.map(row => row[6]), [0, 1, 3, 6, 10, 15]);
    assert.equal(rows.at(-1)[5], 0);
    assert.equal(savings, 36);
    assert.ok(rows.at(-1)[6] < savings);
});

for (const rateType of ['equal', 'decreasing']) {
    for (const extraPaymentEffect of ['shortenPeriod', 'decreaseInstallment']) {
        for (const extraPaymentStrategy of ['fixed', 'increasing']) {
            const options = { rateType, extraPaymentEffect, extraPaymentStrategy };
            const label = Object.values(options).join(' / ');

            test(`${label}: cumulative savings match interest through the same payment`, () => {
                const { rows, savings } = calculate({ ...options, maxExtraPayment: 550 });
                assert.ok(rows.length > 1);
                close(rows[0][6], 0);
                close(rows[1][6], 500 * 0.075 / 12);
                let paidInterest = 0;
                let previousSavings = 0;
                for (const row of rows) {
                    assert.equal(row.length, 7);
                    assert.ok(row.every(Number.isFinite));
                    paidInterest += row[3];
                    const expected = baselineInterest(300000, 0.075 / 12, 300, row[0], rateType)
                        - paidInterest;
                    // The rendered monthly interest has already been rounded to cents.
                    close(row[6], expected, rows.length * 0.005 + 0.011);
                    assert.ok(row[6] >= previousSavings);
                    previousSavings = row[6];
                    if (extraPaymentStrategy === 'increasing' && extraPaymentEffect === 'decreaseInstallment') {
                        assert.ok(row[4] <= 550);
                    }
                }
                assert.equal(rows.at(-1)[5], 0);
                assert.ok(rows.at(-1)[6] <= savings + 0.01);
                if (rows.length < 300) assert.ok(rows.at(-1)[6] < savings);
            });

            test(`${label}: no overpayments means zero savings on every payment`, () => {
                const { rows, savings } = calculate({ ...options, extraPayment: 0 });
                assert.ok(rows.length >= 300);
                assert.ok(rows.every(row => row[6] === 0));
                assert.equal(savings, 0);
            });
        }
    }
}

for (const rateType of ['equal', 'decreasing']) {
    test(`${rateType}: repayment on the first payment has no realized interest savings`, () => {
        const { rows, savings } = calculate({ rateType, extraPayment: 300000 });
        assert.equal(rows.length, 1);
        assert.equal(rows[0][6], 0);
        assert.ok(savings > 0);
    });

    test(`${rateType}: one-month loan has no future interest to save`, () => {
        const { rows, savings } = calculate({ rateType, period: 1 });
        assert.equal(rows.length, 1);
        assert.equal(rows[0][6], 0);
        close(savings, 0);
    });
}
