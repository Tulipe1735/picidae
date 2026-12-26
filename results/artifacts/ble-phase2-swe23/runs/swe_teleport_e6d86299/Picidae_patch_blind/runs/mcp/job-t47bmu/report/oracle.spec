{
  "version": 1,
  "intent": "Renewing the web session must forward reloadUser so User roles: admin, reviewer is displayed.",
  "intentId": "swebench-pro-v2-teleport-e6d86299",
  "cases": [
    {
      "outcome": "Web renewal displays refreshed roles",
      "oracle": [
        {
          "kind": "appears",
          "target": "",
          "expected": "User roles: admin, reviewer"
        }
      ]
    }
  ]
}
