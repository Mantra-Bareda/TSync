const BASE = window.location.pathname.startsWith('/tsync') ? '/tsync' : '';
const socket = io(window.location.origin, { path: BASE + '/socket.io' });

socket.on('connect_error', (err) => {
    console.error("Socket Connection Error:", err.message);
});

let currentChatId = null;
let selectedMessages = new Set();
let isSelectMode = false;
let chatMap = {}; // Tracks { chat_id: is_direct }

const chatList = document.getElementById('chat-list');
const chatBox = document.getElementById('chat-box');
let msgInput = document.getElementById('msg-input');
const sendBtn = document.getElementById('send-btn');
const newChatBtn = document.getElementById('new-chat-btn');
const currentChatTitle = document.getElementById('current-chat-title');
const contextMenu = document.getElementById('context-menu');
const multiSelectBar = document.getElementById('multi-select-bar');
const selectCount = document.getElementById('select-count');
const cancelSelectBtn = document.getElementById('cancel-select-btn');
const deleteSelectedBtn = document.getElementById('delete-selected-btn');
const attachBtn = document.getElementById('attach-btn');
const attachMenu = document.getElementById('attach-menu');
const hiddenFileInput = document.getElementById('hidden-file-input');
let currentFileType = '';

// --- ENSURE TEXTAREA FOR MULTI-LINE ---
// Dynamically convert msg-input to a textarea if it is an input tag
if (msgInput && msgInput.tagName.toLowerCase() === 'input') {
    const ta = document.createElement('textarea');
    ta.id = 'msg-input';
    ta.placeholder = msgInput.placeholder || "Type a message...";
    ta.rows = 1;
    msgInput.parentNode.replaceChild(ta, msgInput);
    msgInput = ta;
}

// --- UTILITIES ---
function formatBytes(bytes) {
    if (!+bytes) return '';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

// (Theme logic was removed from here because base.html handles it globally now!)

// --- SIDEBAR & CHAT LOGIC ---
socket.on('load_sidebar', function(chats) {
    chatList.innerHTML = '';
    chatMap = {};
    chats.forEach(chat => {
        chatMap[chat.id] = chat.type;
        addChatToSidebar(chat.id, chat.name);
    });
    
    // Auto-select chat if redirected
    if (window.autoSelectChatId && chatMap.hasOwnProperty(window.autoSelectChatId)) {
        const el = document.getElementById(`chat-${window.autoSelectChatId}`);
        if(el) el.click();
        window.autoSelectChatId = null; 
    }
});

socket.on('chat_created', function(chat) {
    chatMap[chat.id] = chat.type;
    addChatToSidebar(chat.id, chat.name);
    socket.emit('join_chat_room', { chat_id: chat.id });
    if (chat.auto_select !== false) {
        selectChat(chat.id, chat.name);
    }
});

socket.on('chat_renamed', function(data) {
    const chatEl = document.getElementById(`chat-${data.chat_id}`);
    if (chatEl && !chatEl.isContentEditable) chatEl.innerText = data.new_name;
    if (currentChatId === data.chat_id) currentChatTitle.innerText = data.new_name;
});

socket.on('chat_deleted', function(chat_id) {
    const chatEl = document.getElementById(`chat-${chat_id}`);
    if (chatEl) {
        chatEl.classList.add('deleting');
        setTimeout(() => chatEl.remove(), 400);
    }
    if (currentChatId === chat_id) {
        currentChatId = null;
        currentChatTitle.innerText = 'Select a chat';
        chatBox.innerHTML = '';
        msgInput.disabled = true;
        attachBtn.disabled = true;
    }
});

if (newChatBtn) {
    newChatBtn.addEventListener('click', () => socket.emit('create_chat'));
}

if (chatList) {
    chatList.addEventListener('dblclick', (e) => {
        if (e.target === chatList) {
            socket.emit('create_chat');
        }
    });
}

function addChatToSidebar(id, name) {
    const div = document.createElement('div');
    div.classList.add('chat-list-item');
    div.id = `chat-${id}`;
    div.innerText = name;
    
    div.onclick = (e) => {
        if (div.isContentEditable) return; 
        selectChat(id, div.innerText);
    };

    div.ondblclick = (e) => {
        if (chatMap[id]) return; // Disable renaming for direct messages
        e.stopPropagation(); 
        startInlineRename(div, id);
    };

    div.oncontextmenu = (e) => {
        e.preventDefault();
        const options = [];
        if (chatMap[id] === 'personal') {
            options.push({ label: 'Rename', action: () => startInlineRename(div, id) });
            options.push({ label: 'Delete Thread', class: 'danger', action: () => socket.emit('delete_chat', id) });
        } else if (chatMap[id] === 'direct') {
            options.push({ label: 'Unfriend', class: 'danger', action: () => socket.emit('unfriend', id) });
        } else if (chatMap[id] === 'group') {
            options.push({ label: 'Leave Group', class: 'danger', action: () => socket.emit('leave_group', id) });
        }
        showContextMenu(e.pageX, e.pageY, options);
    };
    chatList.appendChild(div);
}

function startInlineRename(element, id) {
    const originalName = element.innerText;
    element.contentEditable = "true";
    element.focus();

    const range = document.createRange();
    range.selectNodeContents(element);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    function finishRename() {
        element.contentEditable = "false";
        const newName = element.innerText.trim();
        
        if (newName !== '' && newName !== originalName) {
            socket.emit('rename_chat', { chat_id: id, new_name: newName });
            if (currentChatId === id) currentChatTitle.innerText = newName;
        } else {
            element.innerText = originalName; 
        }
        
        element.removeEventListener('blur', finishRename);
        element.removeEventListener('keydown', handleKey);
    }

    function handleKey(e) {
        if (e.key === 'Enter') {
            e.preventDefault(); 
            element.blur();     
        } else if (e.key === 'Escape') {
            element.innerText = originalName; 
            element.blur();
        }
    }

    element.addEventListener('blur', finishRename);
    element.addEventListener('keydown', handleKey);
}

function selectChat(id, name) {
    if (isSelectMode) cancelSelectMode();
    currentChatId = id;
    currentChatTitle.innerText = name;
    msgInput.disabled = false;
    attachBtn.disabled = false;
    document.querySelectorAll('.chat-list-item').forEach(el => el.classList.remove('active'));
    document.getElementById(`chat-${id}`).classList.add('active');
    socket.emit('request_chat_history', id);
}

// --- MESSAGING LOGIC ---
socket.on('load_history', async function(data) {
    if (data.chat_id === currentChatId) {
        chatBox.innerHTML = '';
        for (let msg of data.history) {
            if (msg.text) msg.text = await decryptText(msg.text);
            if (msg.file_name) msg.file_name = await decryptText(msg.file_name);
            if (msg.reply_to) {
                if (msg.reply_to.text) msg.reply_to.text = await decryptText(msg.reply_to.text);
                if (msg.reply_to.file_name) msg.reply_to.file_name = await decryptText(msg.reply_to.file_name);
            }
            displayMessage(msg);
        }
    }
});

socket.on('receive_message', async function(msg) {
    if (msg.chat_id === currentChatId) {
        if (msg.text) msg.text = await decryptText(msg.text);
        if (msg.file_name) msg.file_name = await decryptText(msg.file_name);
        if (msg.reply_to) {
            if (msg.reply_to.text) msg.reply_to.text = await decryptText(msg.reply_to.text);
            if (msg.reply_to.file_name) msg.reply_to.file_name = await decryptText(msg.reply_to.file_name);
        }
        displayMessage(msg);
    }
});

function displayMessage(msgData) {
    const id = msgData.id;
    const wrapper = document.createElement('div');
    wrapper.classList.add('message-wrapper');
    if (msgData.sender_id && msgData.sender_id !== window.CURRENT_USER_ID) {
        wrapper.classList.add('other-user');
    }
    wrapper.id = `msg-${id}`;

    let content;
    
    if (msgData.file_url) {
        content = document.createElement('div');
        content.classList.add('file-block');
        
        // Proxy through Python to bypass ALL Cloudinary restrictions and force exact filenames safely
        const safeUrl = encodeURIComponent(msgData.file_url);
        const safeName = encodeURIComponent(msgData.file_name);
        const safePubId = encodeURIComponent(msgData.public_id || '');
        const resType = encodeURIComponent(msgData.cloudinary_resource_type || '');
        
        const downloadUrl = `${BASE}/proxy_file?url=${safeUrl}&name=${safeName}&public_id=${safePubId}&res_type=${resType}&action=download`;
        const openUrl = `${BASE}/proxy_file?url=${safeUrl}&name=${safeName}&public_id=${safePubId}&res_type=${resType}&action=inline`;

        const iconMap = { 'image': '🖼️', 'pdf': '📄', 'video': '🎥', 'other': '📁' };
        const icon = iconMap[msgData.file_type] || '📁';
        
        const sizeText = msgData.file_size ? `(${formatBytes(msgData.file_size)})` : '';

        content.innerHTML = `
            <div class="file-content-default">
                <div class="file-logo">${icon}</div>
                <div class="file-info-area">
                    <div class="file-type-label">${msgData.file_type} File</div>
                    <div class="file-name-row">
                        ${msgData.file_name} 
                        <span class="file-size-label">${sizeText}</span>
                    </div>
                </div>
            </div>
            
            <div class="file-content-hover">
                <a href="${downloadUrl}" class="file-download-btn" onclick="event.stopPropagation();" target="_blank" title="Download ${msgData.file_name}">
                    <svg viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
                </a>
                <div class="file-open-area" onclick="event.stopPropagation(); window.open('${openUrl}', '_blank')">
                    Open File ↗
                </div>
            </div>
        `;
    } else {
        content = document.createElement('div');
        content.classList.add('message');
        
        const textDiv = document.createElement('div');
        textDiv.classList.add('msg-text-content');
        textDiv.innerText = msgData.text;
        
        if (msgData.edited) {
            const editedSpan = document.createElement('span');
            editedSpan.innerText = ' (edited)';
            editedSpan.style.opacity = '0.5';
            editedSpan.style.fontSize = '0.75rem';
            editedSpan.classList.add('edited-label');
            textDiv.appendChild(editedSpan);
        }
        
        content.appendChild(textDiv);
    }

    if (msgData.sender_id && msgData.sender_id !== window.CURRENT_USER_ID && msgData.sender_name) {
        const nameLabel = document.createElement('div');
        nameLabel.style.fontSize = '0.75rem';
        nameLabel.style.color = 'var(--primary)';
        nameLabel.style.fontWeight = 'bold';
        nameLabel.style.marginBottom = '4px';
        nameLabel.innerText = `@${msgData.sender_name}`;
        content.prepend(nameLabel);
    }
    
    if (msgData.reply_to) {
        const replyBlock = document.createElement('div');
        replyBlock.style.cssText = 'background: rgba(0,0,0,0.1); border-left: 3px solid var(--primary); padding: 5px 10px; margin-bottom: 5px; border-radius: 4px; font-size: 0.8rem; cursor: pointer; display: flex; flex-direction: column; opacity: 0.9;';
        const repliedText = msgData.reply_to.text ? msgData.reply_to.text : (msgData.reply_to.file_name || 'File');
        replyBlock.innerHTML = `
            <span style="font-weight: bold; color: var(--primary); margin-bottom: 2px;">@${msgData.reply_to.sender_name}</span>
            <span style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 250px;">${repliedText}</span>
        `;
        replyBlock.onclick = () => {
            const original = document.getElementById(`msg-${msgData.reply_to.id}`);
            if (original) original.scrollIntoView({ behavior: 'smooth', block: 'center' });
        };
        content.prepend(replyBlock);
    }

    wrapper.appendChild(content);
    chatBox.appendChild(wrapper);
    chatBox.scrollTop = chatBox.scrollHeight;

    // Truncation logic for long texts
    if (!msgData.file_url && content) {
        const textDiv = content.querySelector('.msg-text-content');
        if (textDiv) {
            const lineHeight = parseFloat(window.getComputedStyle(textDiv).lineHeight) || 24;
            if (textDiv.scrollHeight > lineHeight * 3.5) {
                textDiv.style.setProperty('--full-height', textDiv.scrollHeight + 'px');
                textDiv.classList.add('clamped');
                
                const btn = document.createElement('button');
                btn.className = 'show-more-btn';
                btn.innerText = 'Show more';
                btn.onclick = (e) => {
                    e.stopPropagation();
                    if (textDiv.classList.contains('clamped')) {
                        textDiv.classList.remove('clamped');
                        btn.innerText = 'Show less';
                    } else {
                        textDiv.classList.add('clamped');
                        btn.innerText = 'Show more';
                    }
                };
                content.appendChild(btn);
            }
        }
    }

    wrapper.onclick = (e) => {
        if (isSelectMode) { e.preventDefault(); toggleSelection(id, wrapper); }
    };
    
    wrapper.addEventListener('dblclick', (e) => {
        if (!isSelectMode) {
            e.preventDefault();
            setReplyMode(msgData);
        }
    });

    wrapper.oncontextmenu = (e) => {
        e.preventDefault();
        if (isSelectMode) { toggleSelection(id, wrapper); return; }
        
        const contextOptions = [
            { label: 'Reply', action: () => setReplyMode(msgData) },
            { label: msgData.file_url ? 'Copy Link' : 'Copy Text', action: () => copyText(msgData.file_url || msgData.text) }
        ];

        if (!msgData.file_url && msgData.sender_id === window.CURRENT_USER_ID) {
            contextOptions.push({ label: 'Edit', action: () => setEditMode(msgData) });
        }

        contextOptions.push({ label: 'Select', action: () => { isSelectMode = true; toggleSelection(id, wrapper); }});
        contextOptions.push({ 
            label: (chatMap[currentChatId] !== 'personal' && msgData.sender_id !== window.CURRENT_USER_ID) ? 'Delete for me' : 'Delete for everyone', 
            class: 'danger', 
            action: () => socket.emit('delete_messages', { chat_id: currentChatId, msg_ids: [id] }) 
        });

        showContextMenu(e.pageX, e.pageY, contextOptions);
    };
}

// --- MULTI-SELECT LOGIC ---
function toggleSelection(id, element) {
    if (selectedMessages.has(id)) {
        selectedMessages.delete(id);
        element.classList.remove('selected');
    } else {
        selectedMessages.add(id);
        element.classList.add('selected');
    }
    
    if (selectedMessages.size > 0) {
        multiSelectBar.style.display = 'flex';
        selectCount.innerText = `${selectedMessages.size} Selected`;
    } else {
        cancelSelectMode();
    }
}

function cancelSelectMode() {
    isSelectMode = false;
    selectedMessages.clear();
    multiSelectBar.style.display = 'none';
    document.querySelectorAll('.message-wrapper').forEach(el => el.classList.remove('selected'));
}

cancelSelectBtn.onclick = cancelSelectMode;

deleteSelectedBtn.onclick = () => {
    if (selectedMessages.size > 0) {
        socket.emit('delete_messages', { chat_id: currentChatId, msg_ids: Array.from(selectedMessages) });
        cancelSelectMode();
    }
};

socket.on('messages_deleted', function(data) {
    if (data.chat_id === currentChatId) {
        data.msg_ids.forEach(id => {
            const el = document.getElementById(`msg-${id}`);
            if (el) {
                el.classList.add('deleting');
                setTimeout(() => el.remove(), 400);
            }
        });
    }
});

socket.on('message_edited', async function(data) {
    if (data.chat_id === currentChatId) {
        const msgEl = document.getElementById(`msg-${data.msg_id}`);
        if (msgEl) {
            const textContent = msgEl.querySelector('.msg-text-content');
            if (textContent) {
                let newText = data.new_text;
                if (chatMap[currentChatId] === 'personal') {
                    newText = await decryptText(newText);
                }
                textContent.innerText = newText;
                
                if (!msgEl.querySelector('.edited-label')) {
                    const editedSpan = document.createElement('span');
                    editedSpan.innerText = ' (edited)';
                    editedSpan.style.opacity = '0.5';
                    editedSpan.style.fontSize = '0.75rem';
                    editedSpan.classList.add('edited-label');
                    textContent.appendChild(editedSpan);
                }
            }
        }
    }
});

// --- REPLY, EDIT & SENDING LOGIC ---
let replyToMsg = null;
let editMsgId = null;

function setEditMode(msgData) {
    editMsgId = msgData.id;
    cancelReplyMode(); 
    
    let banner = document.getElementById('edit-banner');
    if (!banner) {
        banner = document.createElement('div');
        banner.id = 'edit-banner';
        banner.style.cssText = 'position: absolute; bottom: 100%; left: 0; right: 0; background: var(--background); border: 1px solid var(--border); border-bottom: none; border-radius: 12px 12px 0 0; padding: 10px 15px; display: flex; align-items: center; justify-content: space-between; font-size: 0.85rem; box-shadow: 0 -5px 15px rgba(0,0,0,0.1); z-index: 10;';
        document.getElementById('input-area').appendChild(banner);
    }
    
    banner.innerHTML = `
        <div style="display: flex; flex-direction: column; overflow: hidden; white-space: nowrap;">
            <span style="font-weight: bold; color: var(--primary);">Editing Message</span>
            <span style="opacity: 0.7; overflow: hidden; text-overflow: ellipsis; max-width: 400px;">${msgData.text}</span>
        </div>
        <button onclick="cancelEditMode()" style="background: none; border: none; color: var(--muted-fg); cursor: pointer; font-size: 1.2rem; margin-left: 10px;">&times;</button>
    `;
    banner.style.display = 'flex';
    msgInput.value = msgData.text;
    msgInput.focus();
}

window.cancelEditMode = function() {
    editMsgId = null;
    const banner = document.getElementById('edit-banner');
    if (banner) banner.style.display = 'none';
    msgInput.value = '';
};

function setReplyMode(msgData) {
    replyToMsg = msgData;
    cancelEditMode();
    let banner = document.getElementById('reply-banner');
    if (!banner) {
        banner = document.createElement('div');
        banner.id = 'reply-banner';
        banner.style.cssText = 'position: absolute; bottom: 100%; left: 0; right: 0; background: var(--background); border: 1px solid var(--border); border-bottom: none; border-radius: 12px 12px 0 0; padding: 10px 15px; display: flex; align-items: center; justify-content: space-between; font-size: 0.85rem; box-shadow: 0 -5px 15px rgba(0,0,0,0.1); z-index: 10;';
        document.getElementById('input-area').appendChild(banner);
    }
    
    let senderName = msgData.sender_id === window.CURRENT_USER_ID ? 'You' : (msgData.sender_name || 'Someone');
    let previewText = msgData.text || msgData.file_name || 'File';
    
    banner.innerHTML = `
        <div style="display: flex; flex-direction: column; overflow: hidden; white-space: nowrap;">
            <span style="font-weight: bold; color: var(--primary);">Replying to @${senderName}</span>
            <span style="opacity: 0.7; overflow: hidden; text-overflow: ellipsis; max-width: 400px;">${previewText}</span>
        </div>
        <button onclick="cancelReplyMode()" style="background: none; border: none; color: var(--muted-fg); cursor: pointer; font-size: 1.2rem; margin-left: 10px;">&times;</button>
    `;
    banner.style.display = 'flex';
    msgInput.focus();
}

window.cancelReplyMode = function() {
    replyToMsg = null;
    const banner = document.getElementById('reply-banner');
    if (banner) banner.style.display = 'none';
};

async function sendMessage() {
    const text = msgInput.value.trim();
    if (text !== '' && currentChatId !== null) {
        let textToSend = text;
        if (chatMap[currentChatId] === 'personal') {
            textToSend = await encryptText(text); // Encrypt only if it's a personal chat
        }
        
        if (editMsgId) {
            socket.emit('edit_message', { chat_id: currentChatId, msg_id: editMsgId, new_text: textToSend });
            msgInput.value = '';
            cancelEditMode();
        } else {
            const payload = { chat_id: currentChatId, text: textToSend };
            if (replyToMsg) {
                payload.reply_to = {
                    id: replyToMsg.id,
                    sender_name: replyToMsg.sender_id === window.CURRENT_USER_ID ? 'You' : (replyToMsg.sender_name || 'Someone'),
                    text: replyToMsg.text,
                    file_name: replyToMsg.file_name
                };
                if (chatMap[currentChatId] === 'personal') {
                    if (payload.reply_to.text) payload.reply_to.text = await encryptText(payload.reply_to.text);
                    if (payload.reply_to.file_name) payload.reply_to.file_name = await encryptText(payload.reply_to.file_name);
                }
            }
            
            socket.emit('send_message', payload);
            msgInput.value = '';
            cancelReplyMode();
        }
        
        // Reset input box height
        msgInput.style.height = '48px';
        msgInput.style.overflowY = 'hidden';
        sendBtn.classList.remove('typing');
    }
}

sendBtn.addEventListener('click', async () => await sendMessage());
msgInput.addEventListener('keydown', async (e) => { 
    if (e.key === 'Enter' && !e.shiftKey) { 
        e.preventDefault(); 
        await sendMessage(); 
    } 
});

// --- ATTACHMENT UPLOAD LOGIC ---
attachBtn.addEventListener('click', () => {
    attachMenu.style.display = attachMenu.style.display === 'flex' ? 'none' : 'flex';
});

document.addEventListener('click', (e) => {
    if (!attachBtn.contains(e.target) && !attachMenu.contains(e.target)) {
        attachMenu.style.display = 'none';
    }
});

document.querySelectorAll('.attach-option').forEach(option => {
    option.addEventListener('click', () => {
        currentFileType = option.getAttribute('data-type');
        hiddenFileInput.setAttribute('accept', option.getAttribute('data-accept'));
        hiddenFileInput.click(); 
        attachMenu.style.display = 'none';
    });
});

async function handleFileUploads(files, forcedType) {
    if (!files.length || currentChatId === null) return;

    msgInput.placeholder = "Uploading securely...";
    msgInput.disabled = true;
    attachBtn.disabled = true;

    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        let fileType = forcedType;
        if (!fileType) {
            if (file.type.startsWith('image/')) fileType = 'image';
            else if (file.type === 'application/pdf') fileType = 'pdf';
            else if (file.type.startsWith('video/')) fileType = 'video';
            else fileType = 'other';
        }

        const formData = new FormData();
        formData.append('file', file);
        formData.append('file_type', fileType);

        try {
            const response = await fetch(BASE + '/upload', { method: 'POST', body: formData });
            const data = await response.json();
            
            if (data.url) {
                let encryptedFileName = data.name;
                if (chatMap[currentChatId] === 'personal') {
                    encryptedFileName = await encryptText(data.name);
                }
                
                const payload = { 
                    chat_id: currentChatId, 
                    file_url: data.url,
                    file_name: encryptedFileName,
                    file_type: data.type,       
                    public_id: data.public_id,  
                    cloudinary_resource_type: data.resource_type,
                    file_size: data.size        
                };
                
                if (replyToMsg) {
                    payload.reply_to = {
                        id: replyToMsg.id,
                        sender_name: replyToMsg.sender_id === window.CURRENT_USER_ID ? 'You' : (replyToMsg.sender_name || 'Someone'),
                        text: replyToMsg.text,
                        file_name: replyToMsg.file_name
                    };
                    if (chatMap[currentChatId] === 'personal') {
                        if (payload.reply_to.text) payload.reply_to.text = await encryptText(payload.reply_to.text);
                        if (payload.reply_to.file_name) payload.reply_to.file_name = await encryptText(payload.reply_to.file_name);
                    }
                }
                
                socket.emit('send_message', payload);
            }
        } catch (error) {
            console.error("Upload failed", error);
            alert("Upload failed. Check the console.");
        }
    }
    
    cancelReplyMode();
    hiddenFileInput.value = ''; 
    msgInput.placeholder = "Type a message...";
    msgInput.disabled = false;
    attachBtn.disabled = false;
    msgInput.focus();
}

const MAX_FILE_SIZE = 15 * 1024 * 1024; // 15MB

function filterFiles(fileList) {
    let files = Array.from(fileList);
    if (files.length > 5) {
        alert("You can only upload a maximum of 5 files at once. Only the first 5 will be processed.");
        files = files.slice(0, 5);
    }
    const validFiles = [];
    for (let f of files) {
        if (f.size > MAX_FILE_SIZE) {
            alert(`File ${f.name} is too large. Maximum size is 15MB.`);
        } else {
            validFiles.push(f);
        }
    }
    return validFiles;
}

hiddenFileInput.addEventListener('change', async (e) => {
    if (!e.target.files.length) return;
    const validFiles = filterFiles(e.target.files);
    if (validFiles.length > 0) {
        await handleFileUploads(validFiles, currentFileType);
    }
});

['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
    chatBox.addEventListener(eventName, preventDefaults, false);
});

function preventDefaults(e) {
    e.preventDefault();
    e.stopPropagation();
}

chatBox.addEventListener('dragenter', () => chatBox.style.opacity = '0.5');
chatBox.addEventListener('dragover', () => chatBox.style.opacity = '0.5');
chatBox.addEventListener('dragleave', () => chatBox.style.opacity = '1');
chatBox.addEventListener('drop', async (e) => {
    chatBox.style.opacity = '1';
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        const validFiles = filterFiles(e.dataTransfer.files);
        if (validFiles.length > 0) {
            await handleFileUploads(validFiles, null);
        }
    }
});
// --- SEND BUTTON ANIMATION & AUTO-RESIZE ---
msgInput.addEventListener('input', () => {
    // Auto-resize logic
    msgInput.style.height = '48px'; // Base height to calculate correctly
    const newHeight = msgInput.scrollHeight;
    msgInput.style.height = newHeight + 'px';
    
    if (newHeight > 150) { // Approx 6 lines
        msgInput.style.overflowY = 'auto';
    } else {
        msgInput.style.overflowY = 'hidden';
    }

    if (msgInput.value.trim() !== '') {
        sendBtn.classList.add('typing');
    } else {
        sendBtn.classList.remove('typing');
    }
});

// --- CONTEXT MENU & UTILITIES ---
function showContextMenu(x, y, options) {
    contextMenu.innerHTML = '';
    options.forEach(opt => {
        const item = document.createElement('div');
        item.classList.add('context-menu-item');
        if (opt.class) item.classList.add(opt.class);
        item.innerText = opt.label;
        item.onclick = () => { opt.action(); hideContextMenu(); };
        contextMenu.appendChild(item);
    });

    contextMenu.style.display = 'block';
    const menuWidth = contextMenu.offsetWidth;
    const menuHeight = contextMenu.offsetHeight;
    contextMenu.style.left = (x + menuWidth > window.innerWidth ? x - menuWidth : x) + 'px';
    contextMenu.style.top = (y + menuHeight > window.innerHeight ? y - menuHeight : y) + 'px';
}

function hideContextMenu() { contextMenu.style.display = 'none'; }
document.addEventListener('click', hideContextMenu); 

async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
    } else {
        const textArea = document.createElement("textarea");
        textArea.value = text;
        document.body.appendChild(textArea);
        textArea.select();
        document.execCommand("copy");
        textArea.remove();
    }
}