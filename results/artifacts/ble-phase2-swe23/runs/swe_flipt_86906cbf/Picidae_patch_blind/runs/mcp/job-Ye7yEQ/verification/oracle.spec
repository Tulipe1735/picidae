{
  "version": 1,
  "intent": "Explicitly setting analyticsEnabled to false must resolve to DISABLED.",
  "intentId": "swebench-pro-v2-flipt-86906cbf",
  "oracleHash": "134547b77494c10f113d8c27",
  "cases": [
    {
      "outcome": "Disabled config displays Resolved analytics: DISABLED",
      "oracle": [
        {
          "kind": "appears",
          "target": "",
          "expected": "Resolved analytics: DISABLED"
        }
      ]
    }
  ]
}
