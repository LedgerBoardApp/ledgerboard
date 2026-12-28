# Google Cloud architecture icons

LedgerBoard includes original MIT boundaries and service symbols. It never bundles Google artwork
in the repository, web app or extension. Add official icons once on this device and use them in
any project. The names identify Google products; they do not imply affiliation or endorsement.

## Add icons in LedgerBoard

1. Open [Google Cloud product icons](https://cloud.google.com/icons). Google provides these
   official icons for diagrams and technical documentation. Follow the
   [Google brand guidelines](https://about.google/brand-resource-center/); do not imply
   endorsement or redistribute a full set without permission.
2. Download **Core product icons**, **Product category icons** and **Legacy console icons**.
   The 2025 core and category sets contain 19 product icons and 26 categories. The older console
   set contains 216 icons and is still the only official source for many products, including
   Pub/Sub, Secret Manager, Cloud Load Balancing and Memorystore.
3. In **Diagrams**, open **Shapes** > **Google Cloud** > **Add icons**. Select all three ZIPs
   together, or add them one after another. **or a folder** accepts an unpacked folder; you can
   also drop ZIPs anywhere on the web page, including when no diagram is open. VS Code opens
   separate native ZIP and folder pickers.
4. Search for **Cloud Run**, **GKE**, **Pub/Sub** or **Secret Manager**. The icon is placed above
   its name. The newer icon wins when a product appears in both sets. Only used icons are shared
   in `diagrams/packs/`; the full sets stay on this device and nothing is uploaded.

Together the three releases provide 250 choices. The [mapping](google.map.json) gives common
services stable names and search terms; unknown icons remain available under their filename-derived
name and group. The original SVG is preserved and shown as an isolated image, including its styles
and local references. Remove a device set from **Shapes and icons** > **Remove** without changing
any drawing.

## Optional: convert locally

The command-line converter preserves safe original SVGs, including gradients, masks, clipping and
styles. It can process an unpacked folder; `--paths` is an optional legacy mode that can
approximate or skip artwork and should not be used when exact icons are required. See
[Shape packs](../packs.md) for the converter and file format.
