# Kanban Configuration

```json
{
  "version": 1,
  "workspace": {
    "name": "Synthetic receipt delivery board",
    "boardTitle": "Synthetic receipt delivery board",
    "timezone": "Etc/UTC"
  },
  "appearance": {
    "accent": "#e24a35",
    "density": "comfortable"
  },
  "columns": [
    {
      "id": "inbox",
      "name": "Inbox"
    },
    {
      "id": "next",
      "name": "Next"
    },
    {
      "id": "doing",
      "name": "Doing"
    },
    {
      "id": "blocked",
      "name": "Review / Blocked"
    },
    {
      "id": "done",
      "name": "Done"
    }
  ],
  "entities": [
    {
      "id": "project-alpha",
      "name": "Project Alpha",
      "color": "#167d74"
    }
  ],
  "people": [
    {
      "id": "board-owner",
      "name": "Board Owner",
      "color": "#7257b5"
    },
    {
      "id": "contributor",
      "name": "Contributor",
      "color": "#c96b32"
    }
  ]
}
```
