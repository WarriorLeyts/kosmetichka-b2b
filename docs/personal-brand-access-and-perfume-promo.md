# Personal Angiopharm access and perfume retail promotion

The Team order action `PUT /api/team/orders/:id/angiopharm-access` accepts only
`{enabled: boolean}`. It uses the existing admin/manager order scope. Customer
permission and audit are committed together under a customer row lock. Global
brand exclusions are unchanged. All customer entry points load the permission
from the database; no grant is trusted from cookies, JWT claims or request JSON.
The customer order links to `/angiopharm`; `collection=angiopharm` requires a
verified customer session and forces the viewer's available stock > 0.

Install `scripts/sql/2026-12-02-angiopharm-access.sql` before this server version.
Defaults are false. Never grant real customer access as a smoke test.

`buildPerfumePromoSource` in `scripts/perfume-promo-policy.js` checks posted,
non-deleted 1C price documents against the active `promo_price_selection` rows
(same product, base variant, retail promotional price, amount and period). It
selects the perfumery category tree and excludes original perfumes, original
sets and original decants, including their descendants. Either manual or 1C
category can exclude an original; 1C category controls positive eligibility.
General December documents are included: example product 113320 / ЦБ000002602
comes from НФ-00001580, not just the perfume-named documents in the screenshot.
Products outside perfumery keep their existing pricing rules.

Persist the resulting version 1 evidence under CmsSetting
`promo:shared-perfume-retail` and run `refreshPerfumePromoFlags` under
`withPriceImportLock`, in the same transaction as saving the source. Keep a
backup of the prior setting. This updates eligibility only, never 1C tariffs.
Catalogue/price imports refresh the flags under the existing import lock.
Changing the dated promo selection clears eligibility for the previous window.
The normal campaign start/end/enable gates still apply. A positive retail
promotion takes priority for guests, retail, discount, wholesale and big
wholesale; franchise is unchanged. Shock prices never receive the extra
wholesale percentage discount. Server price indexes, cart/order pricing, native
pricing and price panel comparisons use this same eligibility flag.
