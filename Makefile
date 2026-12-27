SHELL := /bin/bash
.DEFAULT_GOAL := setup
PY := $(HOME)/.venvs/osworld-v2/bin/python
OS := evals/osworld-v2
OUT ?= runs/osworld-v2/pilot-01
SUBSET ?= reproduce/pilot.json
STUDY_OUT ?= runs/study
export OUT SUBSET GT STUDY_OUT
.PHONY: study-linux
study-linux:
	mkdir -p "$(STUDY_OUT)"
	$(MAKE) rq3 RQ3_OUT="$(STUDY_OUT)/linux"
.PHONY: setup download verify doctor test smoke rq1 resume report validate export rq2 rq3 restore
.PHONY: download-full verify-full plan study-check study-online collect inventory pack-traces extract-traces analyze-traces analyze fetch-ble study-replay study-regrade study-rsi study-ble study-swe swe-setup study-web study-report
setup download download-full verify:
	bash reproduce/setup.sh $@
verify-full: verify
	$(PY) reproduce/official.py
plan study-check study-online collect inventory pack-traces extract-traces analyze-traces analyze fetch-ble study-replay study-regrade study-rsi study-ble study-swe study-report:
	bash reproduce/run.sh $@
swe-setup:
	node evals/ble-real-swe/fetch-assets.mjs
	node evals/ble-real-swe/ble-c3-patches.mjs
	node evals/ble-real-swe/verify-calibration.mjs
study-web:
	PLATFORM_OUT="$(STUDY_OUT)/web" node reproduce/platform.mjs web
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
