import re
with open('/media/whatismytotem/DataDrive/Master_folder/TSync/templates/global_chat.html', 'r') as f:
    html = f.read()

ids_to_check = ['chat-list', 'chat-box', 'msg-input', 'send-btn', 'new-chat-btn', 'current-chat-title', 'context-menu', 'multi-select-bar', 'select-count', 'cancel-select-btn', 'delete-selected-btn', 'attach-btn', 'attach-menu', 'hidden-file-input']
for id_ in ids_to_check:
    if f'id="{id_}"' not in html:
        print(f"Missing: {id_}")
