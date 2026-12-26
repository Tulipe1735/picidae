{
  "version": 1,
  "intent": "MARC 880 parser must concatenate all linked alternate script author names including \"ムラカミ ハルキ\".",
  "intentId": "swebench-pro-v2-openlib-0dc5b20f",
  "cases": [
    {
      "outcome": "All 3 author names/aliases appear in #author-aliases",
      "oracle": [
        {
          "kind": "appears",
          "target": "",
          "expected": "村上春樹"
        },
        {
          "kind": "appears",
          "target": "",
          "expected": "ムラカミ ハルキ"
        }
      ]
    }
  ]
}
