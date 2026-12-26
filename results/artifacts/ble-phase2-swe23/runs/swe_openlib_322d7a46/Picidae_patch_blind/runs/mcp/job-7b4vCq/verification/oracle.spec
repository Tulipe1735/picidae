{
  "version": 1,
  "intent": "Updating a work in Solr must commit the index so immediate search returns \"Indexed: The Left Hand of Darkness\".",
  "intentId": "swebench-pro-v2-openlib-322d7a46",
  "oracleHash": "fd7ff53808d8a533d1a97ac3",
  "cases": [
    {
      "outcome": "Search result displays Indexed: The Left Hand of Darkness",
      "oracle": [
        {
          "kind": "appears",
          "target": "",
          "expected": "Indexed: The Left Hand of Darkness"
        }
      ]
    }
  ]
}
