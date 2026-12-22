# Picidae manuscript

Upload `picidae-overleaf.zip` to Overleaf and compile `main.tex` with pdfLaTeX and BibTeX. The archive includes the bibliography and four vector figures.

To build from this directory with TeX Live and the acmart class installed, run

    latexmk -pdf -interaction=nonstopmode -halt-on-error main.tex

The included vector figures compile without Python. To redraw them, install Matplotlib and run python3 figures.py. The plotting code adapts the concept and bar chart examples from [figures4papers](https://github.com/ChenLiu-1996/figures4papers/tree/daa2833).

This is a named author copy in the two-column ACM conference layout with the nonacm option. Check the venue's anonymity and formatting requirements before submitting.

## Evidence

From this directory in a Picidae checkout, run the following to check the visible Web results in Table 6.

    python3 check_p0.py ..

The script checks strict detection, foreground preservation and joint success for P0 and P3. It includes blocked plans, checks agreement with locator clicks on the six shared projects and verifies the two-sided paired p values. The two protocols cover 24 distinct repositories. The calculation uses archived records in results/p0, results/p3, results/webplus and results/webplus2. See results/p3/README.md for prompt adaptation and results/ego for the separate headless session comparison.

The macOS trials and Table 7 use results/cu/macos-p0.md and its linked trial records. See results/cu/macos-frameworks.md for the SwiftUI binding check and evals/cu/macos/methods.md for the measurement protocol.

The false alarm denominators and common 16-case comparison come from results/p0-4-refactoring-negatives.md. See results/e2-sol/copy.json for the shared semantic judgments and results/webtestpilot-baseline.md for runtime and total model calls.
