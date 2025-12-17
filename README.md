## Tally HTTP XML Integration API

This project is a small Node.js/Express API that lets you **push** Sales vouchers to Tally Prime and **pull/export** vouchers (especially Sales) back from Tally using Tally's HTTP XML interface.

The goal is that your website or any frontend can work only with **JSON**, while this API converts JSON ↔ XML and talks to Tally on `http://localhost:9000`.

---

## 1. Prerequisites

- **Node.js** v16 or newer
- **Tally Prime** (or Tally.ERP 9 with HTTP enabled)
- Tally HTTP server running at `http://localhost:9000` (or change `TALLY_URL` in `app.js`).
- Company in Tally named **`Siddharth`** with at least these ledgers:
  - `Cash`
  - `Customer A`
  - `Sales`

You can adjust the company name and ledger names later to match your real data.

---

## 2. Install and Run

From the project root (`D:\siddharth\tally`):

```bash
npm install
npm start   # or: node app.js
```

By default the API listens on:

- `http://localhost:3000`

Make sure:

- Tally is open
- HTTP server is enabled in Tally on the same machine

---

## 3. API Overview

The API exposes three main JSON endpoints:

- **`POST /tally/push`** – push a **Sales** voucher into Tally
- **`POST /tally/export`** – export vouchers from Tally (Day Book) for a date range
- **`POST /tally/export-by-voucher`** – export **specific voucher(s)** (e.g. Sales voucher #1)

Internally:

- Express receives JSON
- The API builds a Tally-compatible XML **ENVELOPE**
- It uses `axios` to POST XML to `TALLY_URL`
- It parses the Tally XML response with `xml2js` and returns **JSON** to the caller

---

## 4. Pushing a Sales Voucher to Tally (`POST /tally/push`)

### 4.1 Request JSON format

```json
{
  "date": "20250401",
  "ledgerName": "Sales",
  "amount": 1000,
  "partyName": "Customer A"
}
```

- **`date`**: voucher date in `YYYYMMDD` format (must be within the current financial period in Tally)
- **`ledgerName`**: the Sales ledger name in Tally (here `Sales`)
- **`amount`**: positive number (e.g. `1000`)
- **`partyName`**: the party ledger (here `Customer A`)

### 4.2 What the server does

In `app.js`, the payload is first validated by `validateVoucherPayload`. Then `buildVoucherXML` creates XML like:

- A `<VOUCHER>` of type `Sales`
- `OBJVIEW="Accounting Voucher View"` (simple accounting voucher, **not** item invoice)
- `<DATE>` and `<EFFECTIVEDATE>` set to your JSON `date`
- Two ledger lines:
  - **Customer A**: `ISDEEMEDPOSITIVE = Yes`, `AMOUNT = -1000` (debit)
  - **Sales**: `ISDEEMEDPOSITIVE = No`, `AMOUNT = +1000` (credit)

That XML is sent to Tally via:

```js
axios.post(TALLY_URL, xml, {
  headers: {
    'Content-Type': 'text/xml',
    'Accept': 'text/xml'
  },
  timeout: AXIOS_TIMEOUT_MS
});
```

The response is parsed and you get JSON like:

```json
{
  "success": true,
  "message": "Voucher pushed to Tally successfully",
  "tallyStatus": null,
  "tallyResponse": {
    "RESPONSE": {
      "CREATED": "1",
      "ALTERED": "0",
      "DELETED": "0",
      "LASTVCHID": "1",
      "ERRORS": "0"
    }
  }
}
```

- `CREATED = "1"` and non‑zero `LASTVCHID` mean the voucher was created.

If Tally returns a **LINEERROR**, the API responds with HTTP **400** and:

```json
{
  "success": false,
  "message": "Tally returned an error",
  "tallyLineError": "Voucher date is missing for: 'Sales' voucher 1...",
  "tallyStatus": null,
  "tallyRaw": { "BODY": { ... } }
}
```

---

## 5. Exporting Vouchers (`POST /tally/export`)

This endpoint asks Tally for the **Day Book** report and returns all vouchers (for a date range) as JSON.

### 5.1 Request JSON format

Minimal example – single day:

```json
{
  "fromDate": "20250401",
  "toDate": "20250401"
}
```

Or a range:

```json
{
  "fromDate": "20250401",
  "toDate": "20250430"
}
```

- Dates are optional; if omitted, Tally uses its default period.

### 5.2 Response shape

```json
{
  "success": true,
  "message": "Exported vouchers from Tally successfully",
  "tallyStatus": null,
  "tallyResponse": {
    "HEADER": { ... },
    "BODY": {
      "IMPORTDATA": {
        "REQUESTDESC": { ... },
        "REQUESTDATA": {
          "TALLYMESSAGE": [
            { "VOUCHER": { ... } },
            { "VOUCHER": { ... } }
          ]
        }
      }
    }
  }
}
```

You typically map `tallyResponse.BODY.IMPORTDATA.REQUESTDATA.TALLYMESSAGE` to get the list of vouchers.

Example extraction (in JS on the frontend or another service):

```js
const tally = response.data.tallyResponse;
const messages = tally.BODY.IMPORTDATA.REQUESTDATA.TALLYMESSAGE;
const list = Array.isArray(messages) ? messages : [messages];

const vouchers = list.map(m => m.VOUCHER);
```

---

## 6. Exporting a Specific Voucher (`POST /tally/export-by-voucher`)

This endpoint first exports vouchers (Day Book) for the given date range, then **filters in Node** by:

- `voucherType` (e.g. `"Sales"`)
- `voucherNumber` (e.g. `"1"`)

### 6.1 Request JSON examples

**Example 1 – Sales voucher number 1 on a specific day:**

```json
{
  "fromDate": "20250401",
  "toDate": "20250401",
  "voucherType": "Sales",
  "voucherNumber": "1"
}
```

**Example 2 – all Sales vouchers for the day (no voucherNumber):**

```json
{
  "fromDate": "20250401",
  "toDate": "20250401",
  "voucherType": "Sales"
}
```

### 6.2 Response shape

```json
{
  "success": true,
  "message": "Exported filtered vouchers from Tally successfully",
  "voucherType": "Sales",
  "voucherNumber": "1",
  "count": 1,
  "vouchers": [
    {
      "VOUCHER": { "VOUCHERNUMBER": "1", "DATE": "20250401", ... }
    }
  ]
}
```

- `count` is the number of matching vouchers.
- `vouchers` contains the full voucher objects (same structure Tally returns).

---

## 7. How to Call from Your Website

Your website (React, Vue, plain JS, etc.) should **never talk directly to Tally**. Instead, it calls this Node API using JSON.

Assume your website is running in the browser and your API is on `http://localhost:3000`.

### 7.1 Example: Push a Sales voucher (browser `fetch`)

```js
async function pushVoucher() {
  const body = {
    date: '20250401',
    ledgerName: 'Sales',
    amount: 1000,
    partyName: 'Customer A'
  };

  const res = await fetch('http://localhost:3000/tally/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  const data = await res.json();
  console.log('Push response:', data);
}
```

### 7.2 Example: Export vouchers for a date

```js
async function exportVouchers() {
  const body = {
    fromDate: '20250401',
    toDate: '20250401'
  };

  const res = await fetch('http://localhost:3000/tally/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  const data = await res.json();
  console.log('Export response:', data);
}
```

### 7.3 Example: Export a specific Sales voucher number

```js
async function exportSalesVoucher(voucherNumber) {
  const body = {
    fromDate: '20250401',
    toDate: '20250401',
    voucherType: 'Sales',
    voucherNumber: String(voucherNumber)
  };

  const res = await fetch('http://localhost:3000/tally/export-by-voucher', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  const data = await res.json();
  console.log('Filtered voucher:', data);
}
```

You can call these functions from a button click handler, form submit, etc.

---

## 8. Typical Integration Flow in a Website

1. **User fills a Sales form** on your site: date, party, amount, description.
2. Your frontend **POSTs JSON to `/tally/push`**.
3. The API pushes to Tally and returns success / error.
4. To show vouchers or reports, your frontend calls:
   - `/tally/export` for a date range, then filters client-side by `VOUCHERTYPENAME === 'Sales'`, or
   - `/tally/export-by-voucher` if it needs one specific voucher.
5. You render the returned JSON as tables, cards, etc., without worrying about XML.

---

## 9. Customizing for Your Environment

- **Company name**: change `<SVCURRENTCOMPANY>Siddharth</SVCURRENTCOMPANY>` in `buildVoucherXML` and `buildExportLedgerVouchersXML`.
- **Voucher type**: currently hard-coded to `Sales` in `buildVoucherXML`; you can add a `voucherType` field in the JSON and inject it instead.
- **Ledger names**: ensure `ledgerName` and `partyName` match exactly with Tally Ledgers.
- **Server port / URL**: adjust `PORT` and `TALLY_URL` at the top of `app.js`.

This README should give you everything you need to understand **how the integration works**, test it with sample JSON, and wire it into your website frontend.