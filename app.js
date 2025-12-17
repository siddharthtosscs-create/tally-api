/**
 * Tally Prime HTTP XML Integration API
 *
 * How to run:
 * 1. Ensure you have Node.js (v16+) installed.
 * 2. From the project directory, install dependencies:
 *      npm install
 * 3. Start the server:
 *      node app.js
 * 4. Make sure Tally Prime is running with the HTTP Server enabled on http://localhost:9000
 *
 * This API exposes JSON-based endpoints that internally talk to Tally Prime
 * using XML over HTTP.
 */

const express = require('express');
const axios = require('axios');
const { parseStringPromise } = require('xml2js');

const app = express();

// ===== Configuration =====
const PORT = process.env.PORT || 3000;
const TALLY_URL = process.env.TALLY_URL || 'http://localhost:9000';
const AXIOS_TIMEOUT_MS = 10000; // 10 seconds

// ===== Middleware =====
app.use(express.json());

/**
 * Basic input validation for /tally/push payload
 * @param {Object} payload
 * @returns {{valid: boolean, errors: string[]}}
 */
function validateVoucherPayload(payload) {
  const errors = [];

  if (!payload) {
    errors.push('Payload is required.');
    return { valid: false, errors };
  }

  const { date, ledgerName, amount, partyName } = payload;

  if (!date) {
    errors.push('date is required (format: YYYYMMDD).');
  } else if (!/^\d{8}$/.test(date)) {
    errors.push('date must be in YYYYMMDD format.');
  }

  if (!ledgerName || typeof ledgerName !== 'string') {
    errors.push('ledgerName is required and must be a string.');
  }

  if (amount === undefined || amount === null || isNaN(Number(amount))) {
    errors.push('amount is required and must be a number.');
  } else if (Number(amount) === 0) {
    errors.push('amount cannot be zero.');
  }

  if (!partyName || typeof partyName !== 'string') {
    errors.push('partyName is required and must be a string.');
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Build Tally XML for a Sales Voucher based on input payload.
 *
 * NOTE:
 * - This is a minimal example. Depending on your Tally configuration,
 *   you may need to add additional tags/fields (e.g., GST details, cost centers).
 * - Amount sign:
 *   * In Tally, for a standard Sales voucher:
 *     - The party ledger line is usually "ISDEEMEDPOSITIVE=Yes" with a negative amount.
 *     - The sales ledger line is "ISDEEMEDPOSITIVE=No" with a positive amount.
 *
 * @param {{date: string, ledgerName: string, amount: number, partyName: string}} payload
 * @returns {string} XML string
 */
function buildVoucherXML(payload) {
  return `
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>Vouchers</REPORTNAME>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>Siddharth</SVCURRENTCOMPANY>
          <SVFROMDATE>${payload.date}</SVFROMDATE>
          <SVTODATE>${payload.date}</SVTODATE>
        </STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>
        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <VOUCHER VCHTYPE="Sales" ACTION="Create" OBJVIEW="Accounting Voucher View">
            <DATE>${payload.date}</DATE>
            <EFFECTIVEDATE>${payload.date}</EFFECTIVEDATE>
            <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
            <ISINVOICE>No</ISINVOICE>
            <PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>
            <PARTYLEDGERNAME>${payload.partyName}</PARTYLEDGERNAME>

            <!-- Party Ledger (Debit) -->
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>${payload.partyName}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
              <AMOUNT>-${Math.abs(payload.amount)}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>

            <!-- Sales Ledger (Credit) -->
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>${payload.ledgerName}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
              <AMOUNT>${Math.abs(payload.amount)}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>

          </VOUCHER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>
`;
}
  

  
  
  

/**
 * Helper to parse Tally XML response and extract key information,
 * including any LINEERROR or STATUS.
 *
 * @param {string} xml
 * @returns {Promise<Object>} Parsed JSON-like structure with some normalization
 */
async function parseTallyResponse(xml) {
  const result = await parseStringPromise(xml, {
    explicitArray: false,
    ignoreAttrs: false,
    trim: true
  });

  // Tally generally wraps everything inside ENVELOPE
  const envelope = result && result.ENVELOPE ? result.ENVELOPE : result;

  // Attempt to normalize common response fields
  let lineError;
  let status;

  try {
    // Common pattern:
    // ENVELOPE.BODY.DATA.IMPORTRESULT.LASTVCHID / CREATED / ALTERED / ERRORS etc.
    const body = envelope.BODY || {};
    const data = body.DATA || body.IMPORTDATA || {};
    const responseNode =
      (data && data.RESPONSE) ||
      (body && body.RESPONSE) ||
      (envelope && envelope.RESPONSE) ||
      null;

    // LINEERROR may appear in different places depending on Tally response
    if (data.LINEERROR) {
      lineError = data.LINEERROR;
    } else if (body.LINEERROR) {
      lineError = body.LINEERROR;
    } else if (responseNode && responseNode.LINEERROR) {
      // Many IMPORT/EXPORT responses wrap details under a RESPONSE node
      lineError = responseNode.LINEERROR;
    }

    // STATUS sometimes appears as "STATUS" string
    if (data.STATUS) {
      status = data.STATUS;
    } else if (body.STATUS) {
      status = body.STATUS;
    } else if (responseNode && responseNode.STATUS) {
      status = responseNode.STATUS;
    }
  } catch (e) {
    // Ignore normalization errors, we will still return raw parsed object
  }

  return {
    raw: result,
    envelope,
    lineError,
    status
  };
}

/**
 * POST /tally/push
 *
 * Accepts JSON:
 * {
 *   "date": "YYYYMMDD",
 *   "ledgerName": "Sales",
 *   "amount": -1000,
 *   "partyName": "Customer A"
 * }
 *
 * Converts to Tally Sales Voucher XML and pushes to Tally Prime.
 */
app.post('/tally/push', async (req, res) => {
  const payload = req.body;

  // Basic validation
  const { valid, errors } = validateVoucherPayload(payload);
  if (!valid) {
    return res.status(400).json({
      success: false,
      message: 'Validation failed',
      errors
    });
  }

  const xml = buildVoucherXML(payload);

  try {
    const response = await axios.post(TALLY_URL, xml, {
      headers: {
        'Content-Type': 'text/xml',
        'Accept': 'text/xml'
      },
      timeout: AXIOS_TIMEOUT_MS
    });

    const parsed = await parseTallyResponse(response.data);

    if (parsed.lineError) {
      // Tally reported a line-level error
      return res.status(400).json({
        success: false,
        message: 'Tally returned an error',
        tallyLineError: parsed.lineError,
        tallyStatus: parsed.status || null,
        tallyRaw: parsed.envelope
      });
    }

    return res.json({
      success: true,
      message: 'Voucher pushed to Tally successfully',
      tallyStatus: parsed.status || null,
      tallyResponse: parsed.envelope
    });
  } catch (error) {
    // Network / timeout / unexpected errors
    console.error('Error while pushing voucher to Tally:', error.message);

    // Axios error shape handling
    if (error.response) {
      // Tally responded with a non-2xx status
      let parsed;
      try {
        parsed = await parseTallyResponse(error.response.data);
      } catch (_) {
        // If parse fails, fall back to raw response
      }

      return res.status(502).json({
        success: false,
        message: 'Tally HTTP server responded with an error status.',
        httpStatus: error.response.status,
        tallyParsed: parsed || null,
        raw: typeof error.response.data === 'string' ? error.response.data : null
      });
    }

    if (error.code === 'ECONNABORTED') {
      return res.status(504).json({
        success: false,
        message: 'Request to Tally timed out',
        details: error.message
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Unexpected error while communicating with Tally',
      details: error.message
    });
  }
});

/**
 * Build XML for exporting vouchers from Tally (Day Book).
 *
 * Filters:
 * - fromDate, toDate: YYYYMMDD strings (optional)
 *
 * We use the "Day Book" report, which reliably returns all vouchers.
 * You can then filter Sales vouchers on the Node/JS side.
 */
function buildExportLedgerVouchersXML(filters = {}) {
  const { fromDate, toDate } = filters;

  const xml =
    `<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Export Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <EXPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>Day Book</REPORTNAME>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>Siddharth</SVCURRENTCOMPANY>
          ${fromDate ? `<SVFROMDATE>${fromDate}</SVFROMDATE>` : ''}
          ${toDate ? `<SVTODATE>${toDate}</SVTODATE>` : ''}
          <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
        </STATICVARIABLES>
      </REQUESTDESC>
    </EXPORTDATA>
  </BODY>
</ENVELOPE>`;

  return xml;
}

/**
 * POST /tally/export
 *
 * Sends an Export XML request to Tally Prime to fetch vouchers (Day Book).
 * Accepts optional JSON body for filters, e.g.:
 * {
 *   "fromDate": "20250401",
 *   "toDate": "20250430"
 * }
 */
app.post('/tally/export', async (req, res) => {
  const filters = req.body || {};
  const xml = buildExportLedgerVouchersXML(filters);

  try {
    const response = await axios.post(TALLY_URL, xml, {
      headers: {
        'Content-Type': 'text/xml',
        'Accept': 'text/xml'
      },
      timeout: AXIOS_TIMEOUT_MS
    });

    const parsed = await parseTallyResponse(response.data);

    if (parsed.lineError) {
      return res.status(400).json({
        success: false,
        message: 'Tally returned an error while exporting vouchers',
        tallyLineError: parsed.lineError,
        tallyStatus: parsed.status || null,
        tallyRaw: parsed.envelope
      });
    }

    return res.json({
      success: true,
      message: 'Exported vouchers from Tally successfully',
      tallyStatus: parsed.status || null,
      tallyResponse: parsed.envelope
    });
  } catch (error) {
    console.error('Error while exporting vouchers from Tally:', error.message);

    if (error.response) {
      let parsed;
      try {
        parsed = await parseTallyResponse(error.response.data);
      } catch (_) {
        // ignore
      }

      return res.status(502).json({
        success: false,
        message: 'Tally HTTP server responded with an error status during export.',
        httpStatus: error.response.status,
        tallyParsed: parsed || null,
        raw: typeof error.response.data === 'string' ? error.response.data : null
      });
    }

    if (error.code === 'ECONNABORTED') {
      return res.status(504).json({
        success: false,
        message: 'Request to Tally timed out during export',
        details: error.message
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Unexpected error while exporting from Tally',
      details: error.message
    });
  }
});

/**
 * POST /tally/export-by-voucher
 *
 * Fetch vouchers from Tally, then filter by:
 * - voucherType (e.g. "Sales")
 * - voucherNumber (e.g. "1")
 *
 * Example body:
 * {
 *   "fromDate": "20250401",
 *   "toDate": "20250401",
 *   "voucherType": "Sales",
 *   "voucherNumber": "1"
 * }
 */
app.post('/tally/export-by-voucher', async (req, res) => {
  const { fromDate, toDate, voucherType, voucherNumber } = req.body || {};

  const xml = buildExportLedgerVouchersXML({ fromDate, toDate });

  try {
    const response = await axios.post(TALLY_URL, xml, {
      headers: {
        'Content-Type': 'text/xml',
        'Accept': 'text/xml'
      },
      timeout: AXIOS_TIMEOUT_MS
    });

    const parsed = await parseTallyResponse(response.data);

    if (parsed.lineError) {
      return res.status(400).json({
        success: false,
        message: 'Tally returned an error while exporting vouchers',
        tallyLineError: parsed.lineError,
        tallyStatus: parsed.status || null,
        tallyRaw: parsed.envelope
      });
    }

    const envelope = parsed.envelope;
    const messages =
      envelope?.BODY?.IMPORTDATA?.REQUESTDATA?.TALLYMESSAGE || [];

    const list = Array.isArray(messages) ? messages : [messages];

    const filtered = list.filter(m => {
      const v = m && m.VOUCHER;
      if (!v) return false;
      if (voucherType && v.VOUCHERTYPENAME !== voucherType) return false;
      if (voucherNumber && v.VOUCHERNUMBER !== voucherNumber) return false;
      return true;
    });

    return res.json({
      success: true,
      message: 'Exported filtered vouchers from Tally successfully',
      voucherType: voucherType || null,
      voucherNumber: voucherNumber || null,
      count: filtered.length,
      vouchers: filtered
    });
  } catch (error) {
    console.error('Error while exporting vouchers by voucher filter from Tally:', error.message);

    if (error.response) {
      let parsed;
      try {
        parsed = await parseTallyResponse(error.response.data);
      } catch (_) {
        // ignore
      }

      return res.status(502).json({
        success: false,
        message: 'Tally HTTP server responded with an error status during export-by-voucher.',
        httpStatus: error.response.status,
        tallyParsed: parsed || null,
        raw: typeof error.response.data === 'string' ? error.response.data : null
      });
    }

    if (error.code === 'ECONNABORTED') {
      return res.status(504).json({
        success: false,
        message: 'Request to Tally timed out during export-by-voucher',
        details: error.message
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Unexpected error while exporting-by-voucher from Tally',
      details: error.message
    });
  }
});

// Simple health check endpoint
app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    message: 'Tally integration API is running.'
  });
});

// Start the server only when not running on Vercel (serverless)
if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Tally integration API listening on port ${PORT}`);
    console.log(`Ensure Tally Prime HTTP Server is running at ${TALLY_URL}`);
  });
}

// Export Express app for Vercel (@vercel/node) and other hosts
module.exports = app;

