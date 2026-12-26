{
  "version": 1,
  "intent": "Supplying a custom keygen must invoke it and display \"Keygen provider: hsm-custom (hsm-01)\".",
  "intentId": "swebench-pro-v2-teleport-f432a71a",
  "cases": [
    {
      "outcome": "Custom keygen output is rendered",
      "oracle": [
        {
          "kind": "appears",
          "target": "",
          "expected": "Keygen provider: hsm-custom (hsm-01)"
        }
      ]
    }
  ]
}
