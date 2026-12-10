# mts-sign

Public hosting for the MTS signing page. No customer data or secrets.

Customers open `https://mtsinstallations.github.io/mts-sign/?t=<token>`. The page reads `form_type` from the sign-off API. Costco links show the two-page form and submit one signature for both pages. Victoria Norman links render that customer's contract PDF in the browser and show the balance due, then submit one owner-buyer signature. Nothing about the customer is stored in this repo.

`vendor/pdfjs` is Mozilla pdf.js 4.10.38 (Apache-2.0), used only to draw the contract onto a canvas.
