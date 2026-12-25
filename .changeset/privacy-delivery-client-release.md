---
'@polygonlabs/oms-wallet-privacy': patch
---

Reading a delivery status no longer leaves a privacy provider client running, so memory and timers stay flat while `getDeliveryStatus` is polled.
