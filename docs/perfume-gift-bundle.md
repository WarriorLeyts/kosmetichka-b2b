# Snow perfume offer

During the enabled December 2026 pricing campaign, a customer chooses exactly three 30 ml Zielinski & Rozen products from the four GUIDs listed in `lib/perfumeBundle.ts`. Repeated scents are allowed. The banner retains the existing wholesale terms in a single compact composition.

A bundle consists of three separate quantity 1 cart/order lines under a `giftBundleId`. Checkout derives the role itself from group position: first paid 999 roubles, two gifts 0 roubles. Submitted roles and prices do not decide eligibility. Product GUIDs, complete groups, campaign bounds, current visibility, aggregate stock and normal order constraints are verified before writes. Single products retain their existing 1C prices. Multiple bundles have separate identifiers. The checkout minimum for a cart containing a validated bundle is999 roubles, allowing a single set to be ordered. Automatic wholesale extra discounts exclude bundle lines.

Apply `prisma/manual/2026-12-03-perfume-gift-bundle.sql` before deploying the generated Prisma client. Both nullable columns leave earlier orders unchanged. Saved carts preserve bundle identifiers across devices; checkout always revalidates them. The campaign ends at Moscow midnight January 1, 2027; committed order prices survive expiry and tier/card changes.

Removing any bundle line expands to all three. Customer/staff quantity or variant edits cannot split a bundle. Picker shortages remove the complete affected group (an otherwise empty order stays unchanged for replacement/cancellation). Ordinary additions never merge into gift lines. Repeating an order asks customers to select a fresh bundle rather than silently repeating free products as paid goods.

Customer web/iOS/Android display paid/gift lines explicitly. Team web/iOS/Android label the same lines in orders and picking. Invoice labels and 1C comments include the gift mechanic; 0 rouble lines remain 0 during export. Existing1C prices are not rewritten by this feature.
