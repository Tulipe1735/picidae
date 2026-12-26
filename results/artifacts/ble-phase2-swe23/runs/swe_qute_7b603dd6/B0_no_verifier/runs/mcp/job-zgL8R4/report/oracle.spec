{
  "version": 1,
  "intent": "Using the external file chooser must return all selected files: \"External selected (2): /tmp/a.txt, /tmp/b.txt\".",
  "intentId": "swebench-pro-v2-qute-7b603dd6",
  "cases": [
    {
      "outcome": "External chooser displays both selected files",
      "oracle": [
        {
          "kind": "appears",
          "target": "",
          "expected": "External selected (2): /tmp/a.txt, /tmp/b.txt"
        }
      ]
    }
  ]
}
