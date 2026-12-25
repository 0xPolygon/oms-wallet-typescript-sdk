---
'@polygonlabs/oms-wallet': minor
'@polygonlabs/oms-server-wallet-sdk': minor
---

Tron transfers and calls accept `maxBurn`, a cap in sun on what the sealed transaction can burn (bandwidth, account activation and the whole `fee_limit`), sponsored or not. WaaS v1.3.0 applies the cap and reports it in the quote; the SDKs refuse a quote that reports no cap or one above it, before anything is sent.
