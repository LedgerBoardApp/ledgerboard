# Azure architecture packs

LedgerBoard includes original MIT boundary shapes for Azure architecture diagrams. It does not
bundle Microsoft artwork in the repository, VSIX, web app or `media/index.html`. This guide shows
how to build icon packs from the official download on your own machine. Azure and the service
names in the mapping are used nominatively to identify Microsoft services; they do not imply
affiliation or endorsement.

## Get the official icon set

1. Open [Azure Icons on Microsoft Learn](https://learn.microsoft.com/en-us/azure/architecture/icons/).
   Read the [icon terms](https://learn.microsoft.com/en-us/azure/architecture/icons/#icon-terms)
   before using the artwork. Microsoft permits use in architectural diagrams, training materials
   and documentation; it reserves all other rights. The icons are not open-source artwork.
2. Agree to the terms on that page and download
   [Azure_Public_Service_Icons_V25.zip](https://arch-center.azureedge.net/icons/Azure_Public_Service_Icons_V25.zip).
   The mapping was written against **V25** (November 2026); if the page offers a newer version,
   check its filenames and categories before using the mapping unchanged.
3. Extract the ZIP outside your LedgerBoard checkout. The example below assumes it is beside the
   checkout, so `../Azure_Public_Service_Icons/Icons` exists. Keep the `Icons` folder and its
   subfolders intact: the mapping uses the official folder structure.

The download uses `Icons/<category>/<number>-icon-service-<service-name>.svg`, for example
`Icons/networking/10061-icon-service-Virtual-Networks.svg` and
`Icons/ai + machine learning/03438-icon-service-Azure-OpenAI.svg`. The numbers can have different
lengths. The mapping uses `**/` so it also works when the input is the enclosing
`Azure_Public_Service_Icons` folder. It gives common services stable IDs, names and search keywords;
the remaining icons use their filename and a category for their official folder, or `Other`.
Copies of a service in several official folders can produce separate shapes; colliding IDs receive
numeric suffixes. No artwork or vendor path data is stored in the mapping.

## Convert locally

From the LedgerBoard checkout with Node 22, run:

```shell
npm run diagram -- pack-from-svg ../Azure_Public_Service_Icons/Icons ../azure-packs --id azure --name "Azure icons" --license "Microsoft icon terms" --origin "Microsoft Azure architecture icons V25" --map docs/diagrams/packs/azure.map.json --split category
```

The output directory must not exist. `--id azure` is the suggested prefix; `--split category`
writes separate packs such as `azure-compute.ledgerpack.json`, `azure-networking.ledgerpack.json`
and `azure-security.ledgerpack.json`. A category exceeding a pack limit can split further into IDs
such as `azure-networking-1`. The converter writes `report.json` alongside the packs: it lists
every icon as `exact`, `approximated` or `skipped`, with reasons. The licence and origin strings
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
3. Search **Shapes** for a service name such as `Virtual network` or `Key Vault`. The Azure icon
   packs are separate from the built-in `azure-groups` boundaries: the manager shows a link to
   this guide when no installed pack has ID `azure` or an `azure-…` ID other than `azure-groups`.
4. Keep any locally generated artwork out of this repository and `media/index.html`. A separate
   maintainer decision and attribution would be required to bundle vendor artwork; do not commit
   it here. Only share generated files with others if your intended use is permitted by the terms.

The [sample drawing](azure-sample.ledgerdraw) is editable and uses only original boundary and basic
shapes; it works without an icon download. See [Shape packs](../packs.md) for installation limits,
collision rules and the complete converter reference.
