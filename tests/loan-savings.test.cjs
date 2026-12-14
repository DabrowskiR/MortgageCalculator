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
        extraPaymentStrategy: 'fixed', maxExtraPayment: 2000,
        calculationMode: 'manual', targetMonths: 120,
        oneTimePayment: 0, oneTimeMonth: 1, ...overrides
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
    return {
        rows, savings, elements,
        realizedSavings: Number(element('info-realized-savings').textContent.replace(/\s|PLN/g, '').replace(',', '.')),
        oneTimeSavings: Number(element('info-one-time-savings').textContent.replace(/\s|PLN/g, '').replace(',', '.')),
        oneTimeProjected: Number(element('info-one-time-projected-savings').textContent.replace(/\s|PLN/g, '').replace(',', '.')),
        requiredExtra: Number(element('info-required-extra').textContent.replace(/\s|PLN/g, '').replace(',', '.')),
        savingsText: element('info-savings').textContent,
        summarySavingsText: element('summary-interest-saved').textContent
    };
}

function close(actual, expected, tolerance = 0.011) {
    assert.ok(Number.isFinite(actual), `Non-finite result: ${actual}`);
    assert.ok(Math.abs(actual - expected) < tolerance,
        `Expected ${expected}, received ${actual}`);
}

test('one-time payment: realized savings grow monthly while lifetime forecast remains separate', () => {
    const { rows, savings, oneTimeSavings, oneTimeProjected } = calculate({
        amount: 1200, interest: 12, period: 12, rateType: 'decreasing',
        extraPayment: 0, oneTimePayment: 600, oneTimeMonth: 1
    });
    assert.equal(rows.length, 6);
    assert.deepEqual(rows.map(row => row[8]), [600, 0, 0, 0, 0, 0]);
    assert.ok(rows.every(row => row[6] === 600));
    assert.deepEqual(rows.map(row => row[7]), [0, 6, 12, 18, 24, 30]);
    assert.deepEqual(rows.map(row => row[9]), [0, 6, 12, 18, 24, 30]);
    assert.equal(savings, 51);
    assert.equal(oneTimeSavings, 30);
    assert.equal(oneTimeProjected, 51);
});

test('one-time payment: savings start only at the selected payment', () => {
    const { rows, savings, oneTimeSavings } = calculate({
        amount: 1200, interest: 12, period: 12, rateType: 'decreasing',
        extraPayment: 0, oneTimePayment: 600, oneTimeMonth: 3
    });
    assert.equal(rows.length, 6);
    assert.deepEqual(rows.map(row => row[9]), [0, 0, 0, 6, 12, 18]);
    assert.equal(rows[2][8], 600);
    assert.equal(savings, 39);
    assert.equal(oneTimeSavings, 18);
});

test('one-time payment: lower-installment effect has independently calculated savings', () => {
    const { rows, savings, oneTimeSavings } = calculate({
        amount: 1200, interest: 12, period: 12, rateType: 'decreasing',
        extraPayment: 0, extraPaymentEffect: 'decreaseInstallment',
        oneTimePayment: 600, oneTimeMonth: 1
    });
    assert.equal(rows.length, 12);
    assert.equal(savings, 36);
    assert.equal(oneTimeSavings, 36);
});

for (const rateType of ['equal', 'decreasing']) {
    for (const extraPaymentEffect of ['shortenPeriod', 'decreaseInstallment']) {
        for (const extraPaymentStrategy of ['fixed', 'increasing']) {
            test(`${rateType}/${extraPaymentEffect}/${extraPaymentStrategy}: one-time payment and monthly payments reconcile`, () => {
                const options = { rateType, extraPaymentEffect, extraPaymentStrategy };
                const { rows, savings, realizedSavings, oneTimeSavings, oneTimeProjected } = calculate({ ...options, oneTimePayment: 20000, oneTimeMonth: 12 });
                assert.equal(rows[11][8], 20000);
                assert.ok(rows.slice(0, 11).every(row => row[9] === 0));
                assert.equal(rows.at(-1)[7], realizedSavings);
                assert.equal(rows.at(-1)[9], oneTimeSavings);
                assert.ok(oneTimeSavings > 0 && oneTimeSavings <= savings);
                let totalExtra = 0;
                let principal = 0;
                for (const row of rows) {
                    assert.ok(row.every(Number.isFinite));
                    totalExtra += row[4] + row[8];
                    principal += row[2] + row[4] + row[8];
                    close(row[6], totalExtra, rows.length * 0.005 + 0.011);
                }
                close(principal, 300000, rows.length * 0.01 + 0.011);
                // Independent projection: replay the actual monthly amounts without the lump sum.
                let comparisonBalance = 300000;
                let comparisonInterest = 0;
                let actualInterest = 0;
                const rate = 0.075 / 12;
                const originalPayment = 300000 * rate / (1 - (1 + rate) ** -300);
                for (const row of rows) {
                    const interest = comparisonBalance * rate;
                    const n = 301 - row[0];
                    const payment = extraPaymentEffect === 'decreaseInstallment'
                        ? comparisonBalance * rate / (1 - (1 + rate) ** -n) : originalPayment;
                    const principal = rateType === 'equal' ? payment - interest
                        : extraPaymentEffect === 'decreaseInstallment' ? comparisonBalance / n : 1000;
                    comparisonInterest += interest;
                    actualInterest += row[3];
                    close(row[9], comparisonInterest - actualInterest, rows.length * 0.01 + 0.5);
                    comparisonBalance = Math.max(0, comparisonBalance - principal - row[4]);
                }
                close(oneTimeSavings, comparisonInterest - actualInterest, rows.length * 0.01 + 0.5);
                close(oneTimeProjected, comparisonInterest
                    + futureInterest(comparisonBalance, rows.length, rateType, extraPaymentEffect)
                    - actualInterest, rows.length * 0.01 + 0.5);
                if (extraPaymentStrategy === 'fixed' || extraPaymentEffect === 'shortenPeriod') {
                    const without = calculate(options);
                    for (const row of rows.slice(0, -1)) {
                        // Same realized fixed monthly payments, no further payments after this row.
                        close(row[9], row[7] - without.rows[row[0] - 1][7], 0.021);
                    }
                }
            });
        }
    }
    test(`${rateType}: target mode counts the one-time payment in the required monthly amount`, () => {
        const base = calculate({ rateType, calculationMode: 'target', targetMonths: 120 });
        const withOne = calculate({ rateType, calculationMode: 'target', targetMonths: 120, oneTimePayment: 50000, oneTimeMonth: 12 });
        assert.ok(withOne.requiredExtra < base.requiredExtra);
        assert.equal(withOne.rows.length, 120);
        assert.equal(withOne.rows[11][8], 50000);
        assert.equal(withOne.rows.at(-1)[5], 0);
    });
}

test('one-time payment is capped at debt remaining after the regular and monthly payment', () => {
    const { rows, savings, oneTimeSavings, oneTimeProjected, elements } = calculate({
        amount: 1200, interest: 12, period: 12, rateType: 'decreasing',
        extraPayment: 100, oneTimePayment: 5000, oneTimeMonth: 1
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0][8], 1000);
    assert.equal(rows[0][6], 1100);
    assert.equal(savings, 66);
    assert.equal(oneTimeSavings, 0);
    assert.equal(oneTimeProjected, 55);
    assert.match(elements.get('info-one-time-status').textContent.replace(/\s/g, ''), /1000,00PLN/);
});

test('one-time payment scheduled after payoff is not counted', () => {
    const { rows, oneTimeSavings, elements } = calculate({ oneTimePayment: 50000, oneTimeMonth: 300 });
    assert.ok(rows.length < 300);
    assert.ok(rows.every(row => row[8] === 0 && row[9] === 0));
    assert.equal(oneTimeSavings, 0);
    assert.match(elements.get('info-one-time-status').textContent, /nie została wykorzystana/);
});

for (const rateType of ['equal', 'decreasing']) {
    for (const extraPaymentEffect of ['shortenPeriod', 'decreaseInstallment']) {
        test(`${rateType}/${extraPaymentEffect}: isolated lump-sum savings match closed-form interest`, () => {
            const { rows, savings, oneTimeSavings, oneTimeProjected } = calculate({
                rateType, extraPaymentEffect, extraPayment: 0,
                oneTimePayment: 20000, oneTimeMonth: 12
            });
            const rate = 0.075 / 12;
            const beforeInterest = baselineInterest(300000, rate, 300, 12, rateType);
            const payment = 300000 * rate / (1 - (1 + rate) ** -300);
            const growth = (1 + rate) ** 12;
            const balance = rateType === 'equal'
                ? 300000 * growth - payment * (growth - 1) / rate : 288000;
            const expected = baselineInterest(300000, rate, 300, 300, rateType)
                - beforeInterest - futureInterest(balance - 20000, 12, rateType, extraPaymentEffect);
            close(savings, expected);
            close(oneTimeProjected, expected);
            let actualPaidInterest = rows.reduce((total, row) => total + row[3], 0);
            const realized = baselineInterest(300000, rate, 300, rows.length, rateType) - actualPaidInterest;
            close(oneTimeSavings, realized, rows.length * 0.005 + 0.011);
        });
    }
    test(`${rateType}: target mode ignores a lump sum scheduled after the target deadline`, () => {
        const base = calculate({ rateType, calculationMode: 'target', targetMonths: 60 });
        const later = calculate({ rateType, calculationMode: 'target', targetMonths: 60, oneTimePayment: 50000, oneTimeMonth: 100 });
        assert.equal(later.requiredExtra, base.requiredExtra);
        assert.equal(later.oneTimeSavings, 0);
        assert.ok(later.rows.every(row => row[8] === 0));
    });
    test(`${rateType}: target mode needs no monthly extra when a lump sum covers the debt`, () => {
        const { rows, requiredExtra } = calculate({
            rateType, calculationMode: 'target', targetMonths: 120,
            oneTimePayment: 300000, oneTimeMonth: 12
        });
        assert.equal(requiredExtra, 0);
        assert.equal(rows.length, 12);
        assert.equal(rows.at(-1)[5], 0);
    });
}

for (const options of [
    { oneTimePayment: -1 }, { oneTimePayment: 'abc' },
    { oneTimePayment: 1000, oneTimeMonth: 0 },
    { oneTimePayment: 1000, oneTimeMonth: 301 },
    { oneTimePayment: 1000, oneTimeMonth: 1.5 }
]) {
    test(`invalid one-time payment is rejected: ${JSON.stringify(options)}`, () => {
        const { rows, elements } = calculate(options);
        assert.equal(rows.length, 0);
        assert.ok(elements.get('one-time-error').textContent || elements.get('one-time-month-error').textContent);
    });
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

// Closed-form cost after stopping overpayments at a selected payment.
function futureInterest(balance, paidMonths, rateType, effect) {
    if (balance === 0) return 0;
    const rate = 0.075 / 12;
    const remaining = 300 - paidMonths;
    if (effect === 'decreaseInstallment') {
        if (rateType === 'decreasing') return balance * rate * (remaining + 1) / 2;
        const factor = (1 + rate) ** remaining;
        return remaining * balance * rate * factor / (factor - 1) - balance;
    }
    if (rateType === 'decreasing') {
        const count = Math.ceil(balance / 1000);
        return rate * (count * balance - 1000 * count * (count - 1) / 2);
    }
    const factor = (1 + rate) ** 300;
    const payment = 300000 * rate * factor / (factor - 1);
    const count = -Math.log1p(-balance * rate / payment) / Math.log1p(rate);
    const fullPayments = Math.max(0, Math.ceil(count - 1e-8) - 1);
    const growth = (1 + rate) ** fullPayments;
    const finalBalance = balance * growth - payment * (growth - 1) / rate;
    return fullPayments * payment + finalBalance * (1 + rate) - balance;
}

test('decreasing installments: hand-calculated monthly savings exclude future interest', () => {
    const { rows, savings, realizedSavings } = calculate({
        amount: 1200, interest: 12, period: 12,
        rateType: 'decreasing', extraPayment: 100
    });
    assert.deepEqual(rows.map(row => row[7]), [0, 1, 3, 6, 10, 15]);
    assert.deepEqual(rows.map(row => row[6]), [100, 200, 300, 400, 500, 600]);
    assert.equal(rows.at(-1)[5], 0);
    assert.equal(savings, 36);
    assert.equal(rows.at(-1)[7], realizedSavings);
    assert.equal(realizedSavings, 15);
    assert.ok(realizedSavings < savings);
});

for (const rateType of ['equal', 'decreasing']) {
    for (const extraPaymentEffect of ['shortenPeriod', 'decreaseInstallment']) {
        for (const extraPaymentStrategy of ['fixed', 'increasing']) {
            const options = { rateType, extraPaymentEffect, extraPaymentStrategy };
            const label = Object.values(options).join(' / ');

            test(`${label}: savings compare interest through the same month and match the realized tile`, () => {
                const { rows, savings, realizedSavings, savingsText, summarySavingsText } = calculate({ ...options, maxExtraPayment: 550 });
                assert.ok(rows.length > 1);
                assert.equal(rows[0][7], 0);
                close(rows[1][7], 500 * 0.075 / 12);
                assert.ok(rows[0][7] < savings);
                let paidInterest = 0;
                let totalExtraPayment = 0;
                let previousSavings = 0;
                for (const row of rows) {
                    assert.equal(row.length, 10);
                    assert.ok(row.every(Number.isFinite));
                    paidInterest += row[3];
                    totalExtraPayment += row[4];
                    // Sum only payments already made, including the current row.
                    close(row[6], totalExtraPayment, row[0] * 0.005 + 0.011);
                    const expected = baselineInterest(300000, 0.075 / 12, 300, row[0], rateType)
                        - paidInterest;
                    // Rendered interest and balance are rounded to cents.
                    close(row[7], expected, row[0] * 0.005 + 0.1);
                    assert.ok(row[7] >= previousSavings);
                    previousSavings = row[7];
                    if (extraPaymentStrategy === 'increasing' && extraPaymentEffect === 'decreaseInstallment') {
                        assert.ok(row[4] <= 550);
                    }
                }
                assert.equal(rows.at(-1)[5], 0);
                assert.equal(rows.at(-1)[7], realizedSavings);
                assert.ok(realizedSavings <= savings);
                assert.equal(savingsText, summarySavingsText);
            });

            test(`${label}: no overpayments means zero savings on every payment`, () => {
                const { rows, savings } = calculate({ ...options, extraPayment: 0 });
                assert.ok(rows.length >= 300);
                assert.ok(rows.every(row => row[7] === 0));
                assert.ok(rows.every(row => row[6] === 0));
                assert.equal(savings, 0);
            });
        }
    }
}

for (const rateType of ['equal', 'decreasing']) {
    for (const targetMonths of [1, 60, 120, 299, 300]) {
        test(`${rateType}: target mode repays within ${targetMonths} months`, () => {
            const { rows, savings, realizedSavings, requiredExtra, elements } = calculate({
                calculationMode: 'target', rateType, targetMonths,
                // Manual controls must not affect the target calculation.
                extraPayment: 1, extraPaymentEffect: 'decreaseInstallment',
                extraPaymentStrategy: 'increasing', maxExtraPayment: 1
            });
            assert.equal(rows.length, targetMonths);
            assert.equal(rows.at(-1)[5], 0);
            assert.equal(rows.at(-1)[7], realizedSavings);
            assert.equal(elements.get('target-extra-card').style.display, 'flex');
            const rate = 0.075 / 12;
            const payment = n => 300000 * rate / (1 - (1 + rate) ** -n);
            const expected = targetMonths === 300 ? 0 : Math.ceil(100 * (rateType === 'equal'
                ? payment(targetMonths) - payment(300)
                : 300000 / targetMonths - 1000)) / 100;
            close(requiredExtra, expected);
            let totalExtra = 0;
            let totalPrincipal = 0;
            for (const [index, row] of rows.entries()) {
                assert.ok(row.every(Number.isFinite));
                assert.ok(row[4] >= 0 && row[4] <= requiredExtra + 0.01);
                if (index < rows.length - 1) close(row[4], requiredExtra);
                close(row[1], row[2] + row[3]);
                totalExtra += row[4];
                totalPrincipal += row[2] + row[4];
                close(row[6], totalExtra, rows.length * 0.005 + 0.011);
            }
            close(totalPrincipal, 300000, rows.length * 0.01 + 0.011);
            if (targetMonths === 300) assert.equal(requiredExtra, 0);
        });
    }
}

for (const targetMonths of [0, -1, 301, 1.5, '', 'abc']) {
    test(`target mode rejects invalid deadline: ${JSON.stringify(targetMonths)}`, () => {
        const { rows, elements } = calculate({ calculationMode: 'target', targetMonths });
        assert.equal(rows.length, 0);
        assert.ok(elements.get('target-months-error').textContent.length > 0);
    });
}

test('switching calculation modes restores manual controls and values', () => {
    const { elements } = calculate({ calculationMode: 'target', extraPayment: 750 });
    const mode = elements.get('calculationMode');
    assert.equal(elements.get('manual-options').style.display, 'none');
    assert.equal(elements.get('target-options').style.display, 'block');
    mode.value = 'manual';
    mode.handlers.change();
    assert.equal(elements.get('manual-options').style.display, 'block');
    assert.equal(elements.get('target-options').style.display, 'none');
    assert.equal(elements.get('extraPayment').value, '750');
});

test('target mode: hand-calculated decreasing loan needs 100 PLN extra for six months', () => {
    const { rows, requiredExtra } = calculate({
        amount: 1200, interest: 12, period: 12, rateType: 'decreasing',
        calculationMode: 'target', targetMonths: 6
    });
    assert.equal(requiredExtra, 100);
    assert.equal(rows.length, 6);
    assert.deepEqual(rows.map(row => row[4]), [100, 100, 100, 100, 100, 100]);
    assert.equal(rows.at(-1)[6], 600);
});

for (const rateType of ['equal', 'decreasing']) {
    test(`${rateType}: target mode handles a 35-year loan and small annual interest`, () => {
        const { rows } = calculate({
            calculationMode: 'target', rateType, period: 420,
            targetMonths: 240, interest: 0.1
        });
        assert.equal(rows.length, 240);
        assert.equal(rows.at(-1)[5], 0);
        assert.ok(rows.every(row => row.every(Number.isFinite)));
    });
}

for (const rateType of ['equal', 'decreasing']) {
    test(`${rateType}: the first payment does not count planned future overpayments`, () => {
        const fixed = calculate({ rateType, extraPaymentEffect: 'decreaseInstallment' });
        const increasing = calculate({
            rateType, extraPaymentEffect: 'decreaseInstallment',
            extraPaymentStrategy: 'increasing'
        });
        assert.equal(fixed.rows[0][7], increasing.rows[0][7]);
        assert.equal(fixed.rows[0][6], 500);
        assert.equal(increasing.rows[0][6], 500);
        assert.ok(increasing.savings > fixed.savings);
    });

    test(`${rateType}: payoff on the first payment has zero realized savings and positive lifetime forecast`, () => {
        const { rows, savings } = calculate({ rateType, extraPayment: 300000 });
        assert.equal(rows.length, 1);
        assert.equal(rows[0][7], 0);
        assert.ok(savings > 0);
    });

    test(`${rateType}: one-month loan has no future interest to save`, () => {
        const { rows, savings } = calculate({ rateType, period: 1 });
        assert.equal(rows.length, 1);
        assert.equal(rows[0][7], 0);
        close(savings, 0);
    });
}
