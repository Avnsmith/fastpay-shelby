.PHONY: all install build lint format format-check test clean ci-check

all: build

install:
	npm install

build: install
	npm run build

lint: install
	npm run lint

format: install
	npm run format

format-check: install
	npm run format:check

test: install
	npm run test

clean:
	rm -rf node_modules
	find . -name "dist" -type d -exec rm -rf {} +
	find . -name "build" -type d -exec rm -rf {} +

ci-check:
	./scripts/ci-check.sh

demo:
	FASTPAY_POLICY_PROGRAM_ID=tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM \
	FASTPAY_SETTLEMENT_PROGRAM_ID=taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs \
	npm run demo:e2e
