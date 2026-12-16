import Papa from 'papaparse'

export const quickBooksFile = [
  'Example Company',
  'Open Invoices',
  'As of May 3, 2022',
  '',
  'Date,Transaction Type,Num,Terms,Due Date,Open Balance,Email,Memo,AutoPay',
  '"Bluebell, Inc.",,,,,,,,',
  '03/30/2022,Invoice,97,Net 30,04/29/2022,358.25,,private invoice note,',
  '04/19/2022,Invoice,102,Net 30,05/19/2022,"3,247.50",owner@example.com,private invoice note,No',
  '04/19/2022,Credit Memo,99,Net 30,05/19/2022,-23.50,other@example.com,ignored,',
  'Total for Bluebell,,,,,"$3,582.25",,,',
  'Fern Workshop,,,,,,,,',
  '01/01/2022,Invoice,72,Net 30,01/31/2022,170.25,auto@example.org,private invoice note,Yes',
  '01/01/2022,Invoice,73,Net 30,01/31/2022,0,paid@example.org,,',
  'Total for Fern Workshop,,,,,$170.25,,,',
].join('\r\n')

export const envelopeId = 'a1900a1d-c281-46c8-ab20-157801ef2090'
export const sampleEnvelope = {
  'Envelope ID': envelopeId,
  Subject: 'Example supplier agreement',
  Status: 'Sent',
  'Sender Name': 'Alex',
  'Recipient Name': 'Jamie',
  'Routing Order': '1',
  Action: 'Delivered',
  'Sent On': '07/09/2025 11:12 AM',
  'Completed On': '',
  'Sender Email': 'owner@example.org',
  'Sender Account ID': '925000',
  'Recipient Type': 'Signer',
  'Recipient Email': 'jamie@example.org',
  'Delivery Method': 'Email',
  'Sign Date': '',
  'Declined Date': '',
  'Envelope Voided Reason': '',
  'Private Message': 'private agreement note',
  'Recipient Phone Number': 'private number',
  'IP Address': 'private address',
}
export const exportReport = (...rows: Partial<typeof sampleEnvelope>[]) =>
  Papa.unparse(rows.map((values) => ({ ...sampleEnvelope, ...values })))
export const docusignFile = exportReport(
  {},
  {
    'Recipient Name': 'Morgan',
    'Recipient Email': 'morgan@example.org',
    Status: '',
    Subject: '',
    'Sender Name': '',
    'Sender Email': '',
    'Sender Account ID': '',
    Action: 'Sent',
    'Sent On': '',
  },
  { 'Recipient Name': 'Riley', 'Recipient Email': 'later@example.org', 'Routing Order': '2', Action: 'Created' },
  {
    'Envelope ID': 'a1900a1d-c281-46c8-ab20-157801ef2091',
    'Recipient Name': 'Taylor',
    'Recipient Email': 'taylor@example.org',
    Subject: 'Review this role',
    'Recipient Type': '',
  },
  {
    'Envelope ID': 'a1900a1d-c281-46c8-ab20-157801ef2092',
    'Recipient Name': 'Pat',
    'Recipient Email': 'done@example.org',
    Subject: 'Complete agreement',
    Status: 'Completed',
    Action: 'Completed',
  },
)
