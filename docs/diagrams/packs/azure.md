# Azure architecture icons

LedgerBoard uses original MIT boundary shapes by default. It never bundles Microsoft artwork in the
repository, web app or extension. Add the official set once on your device, then use its icons in
any project. The names identify Microsoft services; they do not imply affiliation or endorsement.

## Add icons in LedgerBoard

1. Open [Azure Icons on Microsoft Learn](https://learn.microsoft.com/en-us/azure/architecture/icons/)
   and read the [icon terms](https://learn.microsoft.com/en-us/azure/architecture/icons/#icon-terms).
   Microsoft permits use in architectural diagrams, training materials and documentation, including
   copying, distributing and displaying icons for those permitted uses. It reserves all other
   rights. Do not crop, flip, rotate, distort or use an icon to represent your own product.
2. Agree to the terms and download
   [Azure_Public_Service_Icons_V25.zip](https://arch-center.azureedge.net/icons/Azure_Public_Service_Icons_V25.zip).
   Keep the ZIP as downloaded; you do not need to extract it.
3. In **Diagrams**, open **Shapes** > **Azure** and choose **Add icons**. Select the ZIP, or
   choose **or a folder** to select the unpacked folder. You can also drop the ZIP anywhere on
   the web page, even when no diagram is open. VS Code opens separate native ZIP and folder pickers.
4. Search for a service such as **Key Vault**, **Azure AI Search** or **Blob Storage**. The icon
   is placed above its name. The set stays on this device; only icons placed in a drawing are
   shared in that project's `diagrams/packs/`. Other people do not need the ZIP to open the drawing.

The V25 set contains 721 SVGs, including 87 exact duplicates in other folders. LedgerBoard shows
each distinct icon once (634 choices in this release) and keeps the other folder names searchable.
Newer sets may use different filenames: the [mapping](azure.map.json) gives common services stable
names and search terms; unknown icons use their filename and an official folder. The original SVG,
including gradients, clipping, masks and local references, is preserved and rendered as an isolated
image. Nothing is uploaded.

To remove a set from this device, open **Shapes and icons** and choose **Remove** on its row.
Drawings and their shared project icons are unchanged. The [sample drawing](azure-sample.ledgerdraw)
uses only built-in boundaries and basic shapes and opens without a download.

## Optional: convert locally

From a LedgerBoard checkout with Node 22, unpack the ZIP outside the checkout and run:

```shell
npm run diagram -- pack-from-svg ../Azure_Public_Service_Icons/Icons ../azure-packs --id azure --name "Azure icons" --license "Microsoft icon terms" --origin "Microsoft Azure architecture icons V25" --map docs/diagrams/packs/azure.map.json --split category
```

The output directory must not exist. The converter preserves each safe SVG exactly and writes
`report.json` beside the packs. `--strict` refuses a skipped icon. `--paths` is an optional
legacy conversion to bounded paths; it can approximate gradients and skip masks or clipping, so do
not use it when exact vendor artwork is required. Install generated `.ledgerpack.json` files
through **Shapes and icons** > **Add pack…** only when you need manual packs. See
[Shape packs](../packs.md) for the format and limits.
