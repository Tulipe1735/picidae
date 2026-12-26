{
  "version": 1,
  "intent": "Incrementing https://example.com/page/4/item/5 must produce https://example.com/page/4/item/6.",
  "intentId": "swebench-pro-v2-qute-deeb15d6",
  "oracleHash": "4929950f68e954edc030073c",
  "cases": [
    {
      "outcome": "Trailing number 5 increments to 6 while earlier 4 stays unchanged",
      "oracle": [
        {
          "kind": "appears",
          "target": "",
          "expected": "https://example.com/page/4/item/6"
        }
      ]
    }
  ]
}
