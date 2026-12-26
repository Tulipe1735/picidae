{
  "version": 1,
  "intent": "Flushing a 3-event queue must send all 3 events with 0 remaining.",
  "intentId": "swebench-pro-v2-teleport-7744f72c",
  "oracleHash": "b61afe7ecef8852e6ac840fa",
  "cases": [
    {
      "outcome": "All 3 events sent and 0 remaining",
      "oracle": [
        {
          "kind": "appears",
          "target": "",
          "expected": "Flush result: sent=3 remaining=0"
        }
      ]
    }
  ]
}
