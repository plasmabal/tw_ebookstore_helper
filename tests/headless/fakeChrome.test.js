const puppeteer = require('puppeteer');
const { installFakeChrome } = require('./fakeChrome');
const { describeStorageContract } = require('../storageContract');

let browser;
beforeAll(async () => { browser = await puppeteer.launch({ headless: 'shell' }); });
afterAll(async () => { await browser?.close(); });

describeStorageContract(async () => {
  const page = await browser.newPage();
  await page.evaluate(installFakeChrome, {});
  return page;
});
