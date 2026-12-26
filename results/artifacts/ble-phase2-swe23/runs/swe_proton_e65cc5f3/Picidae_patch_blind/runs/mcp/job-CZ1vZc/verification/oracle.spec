{
  "version": 1,
  "intent": "Clicking Refresh Inbox must trigger mail sync immediately and display \"Sync refresh: immediate\".",
  "intentId": "swebench-pro-v2-proton-e65cc5f3",
  "oracleHash": "868fc232a027631220610744",
  "cases": [
    {
      "outcome": "Manual refresh runs immediately and displays Sync refresh: immediate",
      "oracle": [
        {
          "kind": "appears",
          "target": "",
          "expected": "Sync refresh: immediate"
        }
      ]
    }
  ]
}
