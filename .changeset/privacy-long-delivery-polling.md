---
'@polygonlabs/oms-wallet-privacy': patch
---

A `deliveryPolling.timeoutMs` above about 24.8 days no longer fails at once with `OMS_PRIVACY_DELIVERY_TIMEOUT` after the deposit, and a very long `intervalMs` no longer polls in a busy loop.
