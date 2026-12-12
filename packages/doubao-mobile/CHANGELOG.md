# Changelog

## 0.1.0

- Add native Android Doubao Work sign-in through an explicitly advertised app-private file bridge.
- Verify the account before persisting it and reuse the provider's model discovery.
- Handle cancellation, expiry and malformed responses without leaking credentials.
- Use the distinct `doubao-mobile` provider ID and isolated vault/cache defaults.
- Preserve the MIT licensed provider implementation from chenxin799/magpie-doubao 0.2.5 and its upstream credits.

Pending: real-account Android verification, a signed compatible APK, community review and publication.
