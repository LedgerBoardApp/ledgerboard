# AWS architecture packs

LedgerBoard includes original MIT group frames for AWS architecture diagrams. It does not bundle
Amazon artwork in the repository, VSIX, web app or `media/index.html`. This guide builds local icon
packs from the official download. AWS and service or resource names in the mapping are used
nominatively to identify Amazon Web Services offerings; they do not imply affiliation or endorsement.

## Get the official icon set

1. Open [AWS Architecture Icons](https://aws.amazon.com/architecture/icons/). AWS allows customers
   and partners to use the assets in architecture diagrams and materials such as whitepapers,
   presentations, data sheets and posters. Read the current page and the
   [AWS Trademark Guidelines](https://aws.amazon.com/trademark-guidelines/) before using the
   artwork. The icons are Amazon artwork, not open-source artwork; do not assume permission to
   redistribute them or use them as your product logo.
2. Download **Icon package** from that page. The [current July 31, 2026 package](https://d1.awsstatic.com/onedam/marketing-channels/website/public/shared/architecture-icon-release/Icon-package_07312026.5846e92413caa21490223536cc97f1269e44fa92.zip)
   is **07312026** (Q3). AWS publishes packages at the end of January, April and July; there is no
   Q4 release. If a newer release is available, check its filenames and categories before using
   this mapping unchanged.
3. Extract the ZIP outside your LedgerBoard checkout. The mapping was written against the **48px
   SVG** set: service icons are in `Architecture-Service-Icons_07312026/Arch_<category>/48/`;
   resource icons are in `Resource-Icons_07312026/Res_<category>/`. The service download also has
   16, 32 and 64px variants; do not mix sizes in this import. The number is a nominal icon size,
   not necessarily the SVG canvas or `viewBox`. The converter fits the SVG's actual view box.
4. Make `../aws-icons` beside your checkout. Copy only the `48` service folders and their category
   parents, preserving names such as `Arch_Compute/48/Arch_AWS-Lambda_48.svg`. Copy resource
   categories and their SVGs, preserving names such as
   `Res_Compute/Res_Amazon-EC2_Instance_48.svg`. For general resource icons, choose
   `Res_General-Icons/Res_48_Light/` for a light diagram (or `Res_48_Dark/` for a dark diagram),
   not both. Do not copy PNGs, other service sizes, category artwork or group artwork; the latter
   are not needed for the built-in group frames.

The [mapping](aws.map.json) gives common service and resource names stable IDs, categories and search
keywords. The names are facts, not artwork or path data. The converter scans recursively, so the
original `Architecture-Service-Icons_07312026/` and `Resource-Icons_07312026/` parent folders can
also stay in `../aws-icons` if they contain only the selected 48px SVGs. The explicit mappings
match basenames, so they work at either depth. Unmapped icons keep a filename-derived name and ID
with the AWS `Arch_`/`Res_` prefix and size suffix removed; their category comes from the official
folder, or `Other`. Colliding IDs receive numeric suffixes. Keeping a single size avoids accidental
duplicate variants.

## Convert locally

From the LedgerBoard checkout with Node 22, run:

```shell
npm run diagram -- pack-from-svg ../aws-icons ../aws-packs --id aws --name "AWS icons" --license "AWS Architecture Icons terms" --origin "AWS Architecture Icons 07312026" --map docs/diagrams/packs/aws.map.json --size 48 --split category
```

The output directory must not exist. `--id aws` is the suggested prefix; `--split category` writes
packs such as `aws-compute.ledgerpack.json`, `aws-networking.ledgerpack.json` and
`aws-databases.ledgerpack.json`. A category exceeding a pack limit can split further into IDs such
as `aws-networking-1`. `--size 48` gives each shape a 48-unit artwork frame plus a 24-unit label
area; it does not change the source SVG. The converter writes `report.json` alongside the packs: it
lists each file as `exact`, `approximated` or `skipped`, with reasons. The licence and origin strings
are provenance you supply, not a rights check; confirm that your intended use is permitted.

The converter does not support gradients in the pack format: a gradient becomes its first solid
stop by offset. Non-uniform arcs become cubic curves; non-uniform stroke widths and unsupported
stroke treatments can also be approximated. Unsupported artwork such as images, text, filters,
masks, clipping or external references is skipped and reported, not fetched. Review `report.json`
before relying on a converted icon. Add `--strict` to refuse any non-exact icon and write nothing
if you want an exact-only conversion instead. The converter reads local files only: **nothing is
uploaded**, and it never contacts a service.

## Install and use

1. Open **Diagrams** and choose **Shapes** > **Packs…** > **Add pack…**.
2. Select one generated `.ledgerpack.json` file, review its name, ID, version, licence and origin,
   and choose **Install pack**. Repeat for the packs you need. The Studio copies each file unchanged
   into `diagrams/packs/` beside your diagrams; it does not upload anything.
3. Search **Shapes** for a service or resource such as `Amazon EC2`, `Amazon S3` or
   `Amazon DynamoDB table`. The AWS icon packs are separate from built-in `aws-groups`: the manager
   links to this guide when no installed pack has ID `aws` or an `aws-…` ID other than `aws-groups`.
4. Keep locally generated artwork out of this repository and `media/index.html`. Bundling vendor
   artwork would require separate maintainer approval after review of the current terms and an
   attribution and provenance decision. Only share generated files if your intended use is permitted.

The built-in **AWS groups** pack includes AWS Cloud, Region, Availability Zone, VPC, public subnet,
private subnet, security group and Auto Scaling group. These are original container frames with
header labels and no vendor logo or icon: AWS Cloud, VPC and subnets use solid borders; Region,
Availability Zone, security group and Auto Scaling group use dashed borders. The editable
[sample drawing](aws-sample.ledgerdraw) uses only these original group and basic shapes; it works
without an icon download. See [Shape packs](../packs.md) for installation limits, collision rules
and the full converter reference.
