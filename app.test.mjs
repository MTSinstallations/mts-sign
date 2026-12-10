import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const source = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
function harness(response) {
  const calls = [];
  const context = vm.createContext({
    calls, URL, URLSearchParams, Response, AbortController,
    document: { readyState: 'loading', getElementById: () => ({}), addEventListener() {} },
    window: { location: { search: '?t=synthetic-token' }, setTimeout, clearTimeout },
    fetch: async (url) => {
      assert.equal(url, 'https://djduaqegxwjnmjlzjdor.supabase.co/functions/v1/costco-signoff-sign');
      return response;
    },
  });
  vm.runInContext(source, context);
  vm.runInContext(`
    renderAlreadySigned = () => calls.push('signed'); renderThanks = () => calls.push('thanks');
    renderProcessing = () => calls.push('processing'); renderExpired = () => calls.push('expired');
    renderInvalid = () => calls.push('invalid'); renderLoadError = () => calls.push('error');
    setSignButton = () => {}; setFormError = () => calls.push('error');
  `, context);
  return { calls, context };
}
test('a reserved or failed save never renders Already signed', async () => {
  for (const code of [423, 502]) {
    const h = harness(Response.json({ status: 'processing' }, { status: code }));
    await vm.runInContext("postSignature('synthetic-signature')", h.context);
    assert.deepEqual(h.calls, ['processing']);
  }
});
test('a generic conflict is not proof of signing', async () => {
  const h = harness(Response.json({ error: 'other_conflict' }, { status: 409 }));
  await vm.runInContext("postSignature('synthetic-signature')", h.context);
  assert.deepEqual(h.calls, ['error']);
});
test('only confirmed signed responses show success', async () => {
  for (const [code, expected] of [[200, 'thanks'], [409, 'signed']]) {
    const h = harness(Response.json({ status: 'signed', signed_at: '2026-11-02T18:00:00Z' }, { status: code }));
    await vm.runInContext("postSignature('synthetic-signature')", h.context);
    assert.deepEqual(h.calls, [expected]);
  }
});
test('balance amounts keep two decimals, including zero', () => {
  const h = harness();
  assert.equal(vm.runInContext('formatBalance(5102.23)', h.context), '$5,102.23');
  assert.equal(vm.runInContext('formatBalance(0)', h.context), '$0.00');
  assert.equal(vm.runInContext('formatBalance("0.00")', h.context), '$0.00');
  assert.equal(vm.runInContext('formatBalance(null)', h.context), null);
  assert.equal(vm.runInContext('balanceSentence(5102.23)', h.context), "Balance for today's order: $5,102.23");
});
test('victoria_norman does not use the Costco page renderer', async () => {
  const h = harness();
  h.context.response = Response.json({
    status: 'pending',
    form_type: 'victoria_norman',
    header: 'Victoria Norman',
    customer_name: 'Sample Customer',
    balance_amount: 5102.23,
    contract_pdf_url: 'https://example.test/contract.pdf',
  });
  vm.runInContext(`
    renderVictoriaNorman = () => calls.push('vn');
    renderPages = () => calls.push('pages');
    renderUnsupported = () => calls.push('unsupported');
  `, h.context);
  await vm.runInContext('handleLoadResponse(response, 0)', h.context);
  assert.deepEqual(h.calls, ['vn']);
});
test('costco pages still render the Costco form', async () => {
  const h = harness();
  h.context.response = Response.json({
    status: 'pending',
    form_type: 'costco',
    pages: [{ page: 1, image_url: 'https://example.test/p.png' }],
  });
  vm.runInContext(`
    renderVictoriaNorman = () => calls.push('vn');
    renderPages = () => calls.push('pages');
    renderUnsupported = () => calls.push('unsupported');
  `, h.context);
  await vm.runInContext('handleLoadResponse(response, 0)', h.context);
  assert.deepEqual(h.calls, ['pages']);
});
test('an unsupported form type still explains that it is not supported', async () => {
  const h = harness();
  h.context.response = Response.json({ status: 'pending', form_type: 'other_form' });
  vm.runInContext(`
    renderVictoriaNorman = () => calls.push('vn');
    renderPages = () => calls.push('pages');
    renderUnsupported = () => calls.push('unsupported');
  `, h.context);
  await vm.runInContext('handleLoadResponse(response, 0)', h.context);
  assert.deepEqual(h.calls, ['unsupported']);
});
test('flag off and a missing contract have their own screens', async () => {
  for (const [code, error, name] of [[403, 'flag_off', 'flag'], [422, 'contract_unavailable', 'contract']]) {
    const h = harness(Response.json({ error }, { status: code }));
    vm.runInContext(`
      renderFlagOff = () => calls.push('flag');
      renderContractUnavailable = () => calls.push('contract');
    `, h.context);
    await vm.runInContext("postSignature('synthetic-signature')", h.context);
    assert.deepEqual(h.calls, [name]);
  }
});
test('loading a claimed record shows pending confirmation without another signing form', async () => {
  const h = harness();
  h.context.response = Response.json({ status: 'processing' }, { status: 423 });
  await vm.runInContext('handleLoadResponse(response, 0)', h.context);
  assert.deepEqual(h.calls, ['processing']);
});
