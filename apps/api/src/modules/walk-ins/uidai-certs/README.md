# UIDAI Secure QR certificates

Public certificates that UIDAI publishes at https://uidai.gov.in/en/data-and-download. They hold
public keys only, no secrets. `aadhaar-qr.ts` uses them to check that a QR was signed by UIDAI.

- Never delete an expired certificate: cards printed while it was in use still carry its signature.
- When UIDAI publishes a new one, add the `.cer` file here and rebuild the API image.
- Never put a test certificate here.
