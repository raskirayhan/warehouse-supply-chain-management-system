# Warehouse Supply Chain Management System

## Small Bug Fixes

- Production startup now requires `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET`; development retains the existing fallback secrets.
- Refresh-token rotation now atomically consumes a refresh token before creating a replacement session, preventing concurrent reuse.
- Logout now accepts the refresh token from the request body when the refresh-token cookie is unavailable.
- Production API responses no longer expose unhandled internal error messages; development responses retain detailed error messages.
- Admin seeding now requires `ADMIN_PASSWORD`; no predictable default password is used.
- Stripe Checkout success and cancellation URLs must use the configured frontend origin.
