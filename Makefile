SHELL := /bin/bash
PY := $(HOME)/.venvs/osworld-v2/bin/python
OS := evals/osworld-v2
OUT ?= runs/osworld-v2/pilot-01
SUBSET ?= reproduce/pilot.json
export OUT SUBSET GT
.PHONY: setup download verify doctor test smoke rq1 resume report validate export rq2 rq3 restore
setup download verify:
	bash reproduce/setup.sh $@
doctor:
	bash reproduce/run.sh doctor
test:
	$(PY) -m unittest discover -s $(OS)
	node --test test/osworld.test.mjs
	node --test reproduce/*.test.mjs
smoke: doctor test
	bash reproduce/run.sh smoke
rq1 resume: doctor verify
	bash reproduce/run.sh $@
report validate export:
	$(PY) reproduce/report.py $@ "$$OUT"
rq2:
	bash reproduce/run.sh rq2
rq3:
	cargo build --locked --release --manifest-path crates/picidae-native/Cargo.toml
	node reproduce/concurrency.mjs
restore:
	bash reproduce/run.sh restore
