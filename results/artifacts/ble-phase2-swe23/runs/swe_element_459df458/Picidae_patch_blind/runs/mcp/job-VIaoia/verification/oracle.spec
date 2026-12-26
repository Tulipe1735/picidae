{
  "version": 1,
  "intent": "Starting voice broadcast pre-recording must pause and clear playback before creating the pre-recording.",
  "intentId": "swebench-pro-v2-element-459df458",
  "oracleHash": "4decc900e11654d6c7025595",
  "cases": [
    {
      "outcome": "Execution trace shows pause -> clear -> create",
      "oracle": [
        {
          "kind": "appears",
          "target": "",
          "expected": "Order: pause -> clear -> create"
        }
      ]
    }
  ]
}
