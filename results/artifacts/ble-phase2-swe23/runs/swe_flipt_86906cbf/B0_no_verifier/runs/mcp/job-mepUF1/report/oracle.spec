{
  "version": 1,
  "intent": "Explicitly setting analyticsEnabled to false must resolve to DISABLED.",
  "intentId": "swebench-pro-v2-flipt-86906cbf",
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
