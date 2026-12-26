{
  "version": 1,
  "intent": "Fetching only the first track via iterator.next() must process exactly 1 element lazily (\"Processed: 1 of 1000\").",
  "intentId": "swebench-pro-v2-navidrome-669c8f4c",
  "oracleHash": "6ef7ecdbed469c14b78d98d2",
  "cases": [
    {
      "outcome": "Processed count after a single next() call is exactly 1 of 1000",
      "oracle": [
        {
          "kind": "appears",
          "target": "",
          "expected": "Processed: 1 of 1000"
        }
      ]
    }
  ]
}
