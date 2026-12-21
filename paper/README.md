# Picidae manuscript

Upload `picidae-overleaf.zip` to Overleaf and compile `main.tex` with pdfLaTeX and BibTeX. The archive includes the bibliography and four vector figures.

To build from this directory with TeX Live and the acmart class installed, run

    latexmk -pdf -interaction=nonstopmode -halt-on-error main.tex

The included vector figures compile without Python. To redraw them, install Matplotlib and run python3 figures.py. The plotting code adapts the concept and bar chart examples from [figures4papers](https://github.com/ChenLiu-1996/figures4papers/tree/daa2833).

This is a named author copy in the two-column ACM conference layout with the nonacm option. Check the venue's anonymity and formatting requirements before submitting.

## Evidence

The source manuscript and study archive are from [Picidae revision 7cf0ffa](https://github.com/Tulipe1735/picidae/tree/7cf0ffa/results). The paper does not require this checkout to compile. To verify the counts for P0 in Table 6, run the following against that revision.

    python3 check_p0.py /path/to/picidae

The three printed counts are strict detection, foreground preservation and joint success. The earlier manuscript conflated the last two for directed P0 replay. See results/p3/README.md for the P3 pilot adjustment and results/ego for the TaskSpace migration protocol. The false alarm denominators and the common 16-case comparison come from results/p0-4-refactoring-negatives.md. Runtime and all-call counts use separate rows in results/webtestpilot-baseline.md.

The visible browser extension and matched replay controls use the current workspace. See evals/webplus/README.md for the two Chrome builds, results/webplus/summary.json for per-project measurements, and results/e2-sol/copy.json for the six matched copy tasks. Run the following from the project root to check the new evidence.

    node --test test/webplus.test.mjs test/e2-sol.test.mjs test/p0-holdout.test.mjs
