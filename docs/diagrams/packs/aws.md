# AWS architecture icons

LedgerBoard includes original MIT group frames for AWS. It never bundles Amazon artwork in the
repository, web app or extension. Add the official set on this device and use it in any project.
AWS and service names identify Amazon Web Services offerings, not affiliation or endorsement.

## Add icons in LedgerBoard

1. Open [AWS Architecture Icons](https://aws.amazon.com/architecture/icons/). AWS allows customers
   and partners to use the assets in architecture diagrams and materials such as whitepapers,
   presentations, data sheets and posters. Read the current page and the
   [AWS Trademark Guidelines](https://aws.amazon.com/trademark-guidelines/). Do not use icons as
   your product logo or imply AWS endorsement; use AWS names nominatively to identify services, and
   do not assume permission to redistribute them.
2. Download **Icon package**. The [July 31, 2026 package](https://d1.awsstatic.com/onedam/marketing-channels/website/public/shared/architecture-icon-release/Icon-package_07312026.5846e92413caa21490223536cc97f1269e44fa92.zip)
   is `07312026`. AWS publishes at the end of January, April and July; there is no Q4 release.
   Keep the ZIP as downloaded.
3. In **Diagrams**, open **Shapes** > **AWS** > **Add icons**. Select the ZIP, or choose
   **or a folder** for an unpacked folder. A ZIP dropped anywhere on the web page also works,
   including when no diagram is open. VS Code opens separate native ZIP and folder pickers.
4. Search for **Amazon EC2**, **Amazon S3** or **Amazon DynamoDB table**. The icon is placed above
   its name. Only the icons used in drawings are shared in `diagrams/packs/`; the complete set
   stays on this device. Other people can open the drawing without the ZIP.

LedgerBoard selects 64px service and category artwork, resource icons (including light and dark
variants), and group icons; it ignores PNG copies and macOS metadata. The July 2026 release
provides 809 choices after light and dark pairs are combined. The [mapping](aws.map.json)
gives common names stable IDs and search terms. Newer packages may change filenames; unmapped icons
remain available under their filename-derived name and group. The original SVG is preserved,
including local references and styles. Nothing is uploaded.

Remove the device set from **Shapes and icons** > **Remove** without changing drawings. The
[sample drawing](aws-sample.ledgerdraw) uses only original group frames and basic shapes and
opens without an icon download.

## Optional: convert locally

From a LedgerBoard checkout with Node 22, unpack the ZIP outside the checkout. To use the
48px service mapping explicitly, copy only the `48` service folders and resource SVGs into
`../aws-icons`, preserving folder names, then run:

```shell
npm run diagram -- pack-from-svg ../aws-icons ../aws-packs --id aws --name "AWS icons" --license "AWS Architecture Icons terms" --origin "AWS Architecture Icons 07312026" --map docs/diagrams/packs/aws.map.json --size 48 --split category
```

The output directory must not exist. The converter preserves safe SVG exactly and writes
`report.json`. `--strict` refuses skipped icons. `--paths` is an optional legacy conversion that
can approximate gradients and skip clipping or masks; avoid it for exact vendor artwork. Install
generated packs through **Shapes and icons** > **Add pack…** if you need manual packs. See
[Shape packs](../packs.md) for the format and limits.
