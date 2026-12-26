{
  "version": 1,
  "intent": "Parsing \"1.5s\" and \"1500ms\" must both return 1500ms.",
  "intentId": "swebench-pro-v2-flipt-cd18e54a",
  "oracleHash": "10bc8b3a931b73366da7f92d",
  "cases": [
    {
      "outcome": "Extended durations display Parsed durations: 1500ms / 1500ms",
      "oracle": [
        {
          "kind": "appears",
          "target": "",
          "expected": "Parsed durations: 1500ms / 1500ms"
        }
      ]
    }
  ]
}
