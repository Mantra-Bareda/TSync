const BASE = window.location.pathname.startsWith('/tsync') ? '/tsync' : '';
const socket = io(window.location.origin, { path: BASE + '/socket.io' });

socket.on('connect_error', (err) => {
    console.error("Socket Connection Error:", err.message);
});

// Remove old theme logic from here - it's handled safely in base.html now.

// Load SheetJS dynamically for Excel/CSV parsing
if (typeof XLSX === 'undefined') {
    const script = document.createElement('script');
    script.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
    document.head.appendChild(script);
}

let draggedTaskId = null;
let dropTargetId = null;
let dropType = null;
let quickAddTimer = null;
let quickAddData = null;

let currentListId = null;
let allTasks = []; 

const todoSidebarList = document.getElementById('todo-sidebar-list');
const newListBtn = document.getElementById('new-todo-list-btn');
const currentListTitle = document.getElementById('current-list-title');
const todoTree = document.getElementById('todo-tree');
const mainAddBox = document.getElementById('main-add-box');
const inputTemplate = document.getElementById('task-input-template');
const progressContainer = document.getElementById('todo-progress-container');
const progressText = document.getElementById('todo-progress-text');
const progressBar = document.getElementById('todo-progress-bar');
const contextMenu = document.getElementById('context-menu');

// --- IMPORT UI INJECTION ---
const importContainer = document.createElement('div');
importContainer.className = 'import-container';
importContainer.style.display = 'flex';
importContainer.style.alignItems = 'center';
importContainer.style.gap = '8px';
importContainer.style.marginTop = '10px';

const importBtn = document.createElement('button');
importBtn.id = 'import-todo-btn';
importBtn.className = 'action-btn';
importBtn.style.width = '42px'; // Make it a compact square box to match standard UI
importBtn.style.display = 'flex';
importBtn.style.justifyContent = 'center';
importBtn.style.alignItems = 'center';
importBtn.title = 'Import a todo list';
const importSvgIcon = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 16 16"><path fill-rule="evenodd" d="M3.5 10a.5.5 0 0 1-.5-.5v-8a.5.5 0 0 1 .5-.5h9a.5.5 0 0 1 .5.5v8a.5.5 0 0 1-.5.5h-2a.5.5 0 0 0 0 1h2A1.5 1.5 0 0 0 14 9.5v-8A1.5 1.5 0 0 0 12.5 0h-9A1.5 1.5 0 0 0 2 1.5v8A1.5 1.5 0 0 0 3.5 11h2a.5.5 0 0 0 0-1z"/><path fill-rule="evenodd" d="M7.646 15.854a.5.5 0 0 0 .708 0l3-3a.5.5 0 0 0-.708-.708L8.5 14.293V5.5a.5.5 0 0 0-1 0v8.793l-2.146-2.147a.5.5 0 0 0-.708.708z"/></svg>';
importBtn.innerHTML = importSvgIcon;

const tooltipWrapper = document.createElement('div');
tooltipWrapper.className = 'info-tooltip-wrapper';
tooltipWrapper.innerHTML = `
    <span class="info-icon">i</span>
    <div class="info-tooltip-content">
        <p>Format required (CSV/XLSX):</p>
        <img src="${BASE}/static/images/upload_format.png" alt="Format" style="max-width: 250px; width: 100%; border-radius: 8px; border: 1px solid var(--border);" />
    </div>
`;

const fileInput = document.createElement('input');
fileInput.type = 'file';
fileInput.id = 'import-todo-input';
fileInput.accept = '.csv, .xlsx, .xls';
fileInput.style.display = 'none';

importContainer.appendChild(importBtn);
importContainer.appendChild(tooltipWrapper);
importContainer.appendChild(fileInput);

if (newListBtn && newListBtn.parentNode) {
    newListBtn.parentNode.insertBefore(importContainer, newListBtn.nextSibling);
}

importBtn.addEventListener('click', () => {
    if (!currentListId) {
        alert("Please select or create a To-Do list first to import into!");
        return;
    }
    fileInput.click();
});

fileInput.addEventListener('change', async (e) => {
    if (!currentListId) return;
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (evt) => {
        try {
            if (typeof XLSX === 'undefined') {
                alert("Excel parser is still loading. Please try again in a second.");
                return;
            }
            importBtn.innerHTML = '⏳';
            importBtn.disabled = true;

            const data = new Uint8Array(evt.target.result);
            const workbook = XLSX.read(data, {type: 'array'});
            const worksheet = workbook.Sheets[workbook.SheetNames[0]];
            const json = XLSX.utils.sheet_to_json(worksheet, {header: 1}); 

            // --- 1. FORMAT & HEADER VALIDATION ---
            let headerRowIndex = -1;
            for (let i = 0; i < Math.min(10, json.length); i++) {
                if (json[i] && json[i].length > 0 && typeof json[i][0] === 'string' && json[i][0].toLowerCase().includes('sr')) {
                    headerRowIndex = i;
                    break;
                }
            }
            
            if (headerRowIndex === -1) {
                alert("Invalid file format. Could not find a valid header row starting with 'SR no'.");
                return;
            }

            const actualHeaders = json[headerRowIndex].map(h => h != null ? String(h).trim().toLowerCase() : '');
            // Remove trailing empty columns in case user accidentally clicked/formatted extra cells in Excel
            while (actualHeaders.length > 0 && actualHeaders[actualHeaders.length - 1] === '') { actualHeaders.pop(); }
            
            const expectedHeaders = ['sr no', 'sub sr no', 'sub-sub sr no', 'task', 'description'];
            const isMatch = actualHeaders.length === expectedHeaders.length && 
                            actualHeaders.every((val, index) => val === expectedHeaders[index]);

            if (!isMatch) {
                alert("Invalid columns! The file must exactly contain these 5 columns in order:\nSR no, sub sr no, Sub-sub sr no, Task, Description");
                return;
            }

            const encryptedTodos = [];
            let srMap = {}; // Map to track exact Parent IDs based on SR numbering combinations
            let orderCounter = 0;
            let startIndex = headerRowIndex + 1;

            for (let i = startIndex; i < json.length; i++) {
                const row = json[i];
                if (!row || row.length === 0) continue; 
                
                // Convert numbers to strings safely for map mapping
                const sr = row[0] != null ? String(row[0]).trim() : '';
                const subSr = row[1] != null ? String(row[1]).trim() : '';
                const subSubSr = row[2] != null ? String(row[2]).trim() : '';
                
                const taskText = row[3] != null ? String(row[3]).trim() : ''; 
                const descText = row[4] != null ? String(row[4]).trim() : '';

                // --- 2. ROW DATA VALIDATION ---
                if (!sr || !taskText) continue; // Skip row if 'SR no' or 'Task' is missing entirely

                const tempId = 'temp_' + i;
                let parentTempId = null, level = 0;

                if (sr && subSr && subSubSr) { 
                    level = 2; 
                    parentTempId = srMap[sr + '-' + subSr] || null; 
                    srMap[sr + '-' + subSr + '-' + subSubSr] = tempId;
                } else if (sr && subSr) { 
                    level = 1; 
                    parentTempId = srMap[sr] || null; 
                    srMap[sr + '-' + subSr] = tempId; 
                } else if (sr) { 
                    level = 0; 
                    srMap[sr] = tempId; 
                } else {
                    level = 0; // Fallback for rows entirely missing SR data
                }

                const encText = await encryptText(String(taskText));
                const encDesc = await encryptText(String(descText));

                encryptedTodos.push({
                    temp_id: tempId, parent_temp_id: parentTempId,
                    text: encText, description: encDesc,
                    level: level, order: orderCounter++
                });
            }

            if (encryptedTodos.length > 0) socket.emit('add_todos_bulk', { list_id: currentListId, todos: encryptedTodos });
            else alert("No valid tasks found in the file.");
        } catch (err) {
            console.error(err);
            alert("Failed to parse file. Please ensure it is a valid CSV or Excel format.");
        } finally {
            e.target.value = '';
            importBtn.innerHTML = importSvgIcon;
            importBtn.disabled = false;
        }
    };
    reader.readAsArrayBuffer(file);
});

// --- EXPORT UI INJECTION ---
const exportBtn = document.createElement('button');
exportBtn.id = 'export-todo-btn';
exportBtn.title = 'Export this todo';
exportBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="currentColor" viewBox="0 0 16 16"><path fill-rule="evenodd" d="M3.5 6a.5.5 0 0 0-.5.5v8a.5.5 0 0 0 .5.5h9a.5.5 0 0 0 .5-.5v-8a.5.5 0 0 0-.5-.5h-2a.5.5 0 0 1 0-1h2A1.5 1.5 0 0 1 14 6.5v8a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 14.5v-8A1.5 1.5 0 0 1 3.5 5h2a.5.5 0 0 1 0 1z"/><path fill-rule="evenodd" d="M7.646.146a.5.5 0 0 1 .708 0l3 3a.5.5 0 0 1-.708.708L8.5 1.707V10.5a.5.5 0 0 1-1 0V1.707L5.354 3.854a.5.5 0 1 1-.708-.708z"/></svg>';
exportBtn.style.display = 'none';
document.body.appendChild(exportBtn);

exportBtn.addEventListener('click', () => {
    if (!currentListId || allTasks.length === 0) {
        alert("No tasks to export in this list!");
        return;
    }

    // 1. Rebuild the visual tree to get correct ordering
    const tree = [];
    const lookup = {};
    allTasks.forEach(t => { t.children = []; lookup[t.id] = t; });
    allTasks.forEach(t => {
        if (t.parent_id && lookup[t.parent_id]) lookup[t.parent_id].children.push(t);
        else tree.push(t);
    });
    
    function sortNodes(nodes) {
        nodes.sort((a, b) => { const diff = (a.order || 0) - (b.order || 0); return diff !== 0 ? diff : a.id.localeCompare(b.id); });
        nodes.forEach(n => sortNodes(n.children));
    }
    sortNodes(tree);

    // 2. Generate rows
    let csvRows = [['SR no', 'sub sr no', 'Sub-sub sr no', 'Task', 'Description'].join(',')];
    const escapeCsv = (str) => { if (str == null) return ''; let s = String(str).replace(/"/g, '""'); if (s.search(/("|,|\n)/g) >= 0) s = `"${s}"`; return s; };

    function traverseAndExport(nodes, srPrefixes) {
        nodes.forEach((node, index) => {
            const currentSr = index + 1;
            const newPrefixes = [...srPrefixes, currentSr];
            csvRows.push([newPrefixes[0] || '', newPrefixes[1] || '', newPrefixes[2] || '', escapeCsv(node.text), escapeCsv(node.description)].join(','));
            if (node.children && node.children.length > 0) traverseAndExport(node.children, newPrefixes);
        });
    }
    traverseAndExport(tree, []);

    // 3. Trigger standard download with UTF-8 BOM so Excel opens it with Emojis intact
    const blob = new Blob([new Uint8Array([0xEF, 0xBB, 0xBF]), csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `todo_export_${currentListTitle.innerText.replace(/[^a-z0-9]/gi, '_').toLowerCase() || 'list'}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
});

// --- COLLAPSE/EXPAND ALL UI INJECTION ---
const toggleAllBtn = document.createElement('button');
toggleAllBtn.id = 'toggle-all-btn';
toggleAllBtn.className = 'icon-btn-small';
toggleAllBtn.style.marginLeft = 'auto'; // Pushes it perfectly to the right side of the container
toggleAllBtn.style.width = 'auto';
toggleAllBtn.style.padding = '0 12px';
toggleAllBtn.style.fontSize = '0.85rem';
toggleAllBtn.style.fontWeight = '600';
toggleAllBtn.style.display = 'none';

if (progressContainer) {
    progressContainer.appendChild(toggleAllBtn);
}

function updateToggleAllButton() {
    const tasksWithChildren = allTasks.filter(t => allTasks.some(child => child.parent_id === t.id));
    if (tasksWithChildren.length === 0) {
        toggleAllBtn.style.display = 'none';
        return;
    }
    toggleAllBtn.style.display = 'flex';

    const allClosed = tasksWithChildren.every(t => t.isCollapsed);
    if (allClosed) {
        toggleAllBtn.innerHTML = 'Open All <span style="margin-left: 4px; font-size: 0.7rem;">▼</span>';
        toggleAllBtn.title = 'Open all sub-tasks';
    } else {
        toggleAllBtn.innerHTML = 'Close All <span style="margin-left: 4px; font-size: 0.7rem;">▲</span>';
        toggleAllBtn.title = 'Close all sub-tasks';
    }
}

toggleAllBtn.addEventListener('click', () => {
    const tasksWithChildren = allTasks.filter(t => allTasks.some(child => child.parent_id === t.id));
    if (tasksWithChildren.length === 0) return;
    
    const allClosed = tasksWithChildren.every(t => t.isCollapsed);
    const newState = !allClosed;
    
    tasksWithChildren.forEach(t => t.isCollapsed = newState);
    renderTree();
});

// --- SIDEBAR LOGIC ---
socket.on('load_todo_sidebar', function(lists) {
    todoSidebarList.innerHTML = '';
    lists.forEach(list => addListToSidebar(list.id, list.name));
});

socket.on('todo_list_created', function(list) {
    addListToSidebar(list.id, list.name);
    selectList(list.id, list.name);
});

socket.on('todo_list_renamed', function(data) {
    const listEl = document.getElementById(`list-${data.list_id}`);
    if (listEl && !listEl.isContentEditable) listEl.innerText = data.new_name;
    if (currentListId === data.list_id) currentListTitle.innerText = data.new_name;
});

socket.on('todo_list_deleted', function(list_id) {
    const listEl = document.getElementById(`list-${list_id}`);
    if (listEl) {
        listEl.classList.add('deleting');
        setTimeout(() => listEl.remove(), 400);
    }
    if (currentListId === list_id) {
        currentListId = null;
        currentListTitle.innerText = 'Select a list';
        todoTree.innerHTML = '';
        mainAddBox.style.display = 'none';
        progressContainer.style.display = 'none';
        exportBtn.style.display = 'none';
    }
});

// Double click blank space to create list
todoSidebarList.addEventListener('dblclick', (e) => {
    if (e.target === todoSidebarList) socket.emit('create_todo_list');
});
newListBtn.addEventListener('click', () => socket.emit('create_todo_list'));

function addListToSidebar(id, name) {
    const div = document.createElement('div');
    div.classList.add('chat-list-item');
    div.id = `list-${id}`;
    div.innerText = name;
    
    div.onclick = () => { if (!div.isContentEditable) selectList(id, div.innerText); };
    div.ondblclick = (e) => { e.stopPropagation(); startInlineRename(div, id, 'rename_todo_list'); };
    div.oncontextmenu = (e) => {
        e.preventDefault();
        showContextMenu(e.pageX, e.pageY, [
            { label: 'Rename', action: () => startInlineRename(div, id, 'rename_todo_list') },
            { label: 'Delete List', class: 'danger', action: () => { if(confirm("Delete list?")) socket.emit('delete_todo_list', id); } }
        ]);
    };
    todoSidebarList.appendChild(div);
}

function selectList(id, name) {
    currentListId = id;
    currentListTitle.innerText = name;
    mainAddBox.style.display = 'block';
    progressContainer.style.display = 'flex';
    exportBtn.style.display = 'flex';
    document.querySelectorAll('.chat-list-item').forEach(el => el.classList.remove('active'));
    document.getElementById(`list-${id}`).classList.add('active');
    socket.emit('request_todos', id);
}

// --- TASK LOGIC ---
socket.on('load_todos', async function(data) {
    if (data.list_id === currentListId) {
        for (let t of data.todos) {
            t.text = await decryptText(t.text);
            t.description = await decryptText(t.description);
        }
        allTasks = data.todos;
        renderTree();
    }
});

socket.on('todo_added', async function(task) {
    if (task.list_id === currentListId) {
        task.text = await decryptText(task.text);
        task.description = await decryptText(task.description);
        allTasks.push(task);
        renderTree();
    }
});

socket.on('todo_updated', async function(data) {
    if (data.list_id === currentListId) {
        const task = allTasks.find(t => t.id === data.id);
        if (task) {
            if (data.text !== undefined) task.text = await decryptText(data.text);
            if (data.description !== undefined) task.description = await decryptText(data.description);
            if (data.completed !== undefined) task.completed = data.completed;
            renderTree(); 
        }
    }
});

socket.on('todos_imported', function(data) {
    if (data.list_id === currentListId) {
        socket.emit('request_todos', currentListId);
    }
});

socket.on('todos_deleted', function(data) {
    if (data.list_id === currentListId) {
        allTasks = allTasks.filter(t => !data.todo_ids.includes(t.id));
        renderTree();
    }
});

// --- RENDER TREE ---
function renderTree() {
    // Preserve the active input form across socket re-renders
    const hasActiveForm = activeForm && activeForm.parentNode;
    if (hasActiveForm) activeForm.remove();

    todoTree.innerHTML = '';
    updateProgress();
    const tree = [];
    const lookup = {};
    allTasks.forEach(t => { t.children = []; lookup[t.id] = t; });
    allTasks.forEach(t => {
        if (t.parent_id && lookup[t.parent_id]) lookup[t.parent_id].children.push(t);
        else tree.push(t);
    });
    
    function sortNodes(nodes) {
        nodes.sort((a, b) => {
            const diff = (a.order || 0) - (b.order || 0);
            return diff !== 0 ? diff : a.id.localeCompare(b.id);
        });
        nodes.forEach(n => sortNodes(n.children));
    }
    sortNodes(tree);

    tree.forEach(rootTask => todoTree.appendChild(createTaskDOM(rootTask)));

    // Reattach the active input form exactly where it was
    if (hasActiveForm) {
        const parentId = activeForm.getAttribute('data-parent-id');
        const parentContainer = (parentId && parentId !== 'null') ? (document.getElementById(`wrapper-${parentId}`) || todoTree) : todoTree;
        parentContainer.appendChild(activeForm);
    }
}

function updateProgress() {
    if (allTasks.length === 0) {
        progressText.innerText = '0/0'; 
        progressBar.style.width = '0%'; 
        updateToggleAllButton();
        return;
    }
    const completed = allTasks.filter(t => t.completed).length;
    progressText.innerText = `${completed}/${allTasks.length}`;
    progressBar.style.width = `${(completed / allTasks.length) * 100}%`;
    updateToggleAllButton();
}

// --- AUTO-CHECK CASCADING LOGIC ---
function toggleTaskCompletion(taskId, newStatus) {
    const updates = [];
    const taskMap = {};
    allTasks.forEach(t => taskMap[t.id] = t);

    function setStatus(id, status) {
        if (taskMap[id] && taskMap[id].completed !== status) {
            taskMap[id].completed = status;
            updates.push({ id: id, completed: status });
        }
    }

    // 1. Set the target task
    setStatus(taskId, newStatus);

    // 2. Cascade Downwards (Top-Down)
    function cascadeDown(id, status) {
        // If the user unchecks a task, do NOT cascade down to uncheck sub-tasks
        if (status === false) return;

        const children = allTasks.filter(t => t.parent_id === id);
        children.forEach(child => {
            setStatus(child.id, status);
            cascadeDown(child.id, status);
        });
    }
    cascadeDown(taskId, newStatus);

    // 3. Cascade Upwards (Bottom-Up)
    function cascadeUp(id) {
        const t = taskMap[id];
        if (!t || !t.parent_id) return;
        
        const parentId = t.parent_id;
        const siblings = allTasks.filter(sibling => sibling.parent_id === parentId);
        
        if (newStatus === true) {
            // Check if all siblings are completed
            const allCompleted = siblings.every(sibling => taskMap[sibling.id].completed);
            if (allCompleted) {
                setStatus(parentId, true);
                cascadeUp(parentId); // Continue up
            }
        } else {
            // If we are unchecking, the parent MUST also be unchecked
            if (taskMap[parentId] && taskMap[parentId].completed) {
                setStatus(parentId, false);
                cascadeUp(parentId); // Continue up
            }
        }
    }
    cascadeUp(taskId);

    // Emit all updates and instantly apply them locally for snappy UI
    updates.forEach(update => {
        socket.emit('update_todo', { list_id: currentListId, id: update.id, completed: update.completed });
    });
    
    renderTree();
}

function createTaskDOM(task) {
    const wrapper = document.createElement('div');
    wrapper.classList.add('task-wrapper');
    wrapper.id = `wrapper-${task.id}`;

    // Restore collapsed state if it was toggled previously
    if (task.isCollapsed) {
        wrapper.classList.add('collapsed');
    }

    const row = document.createElement('div');
    row.classList.add('task-row');
    if (task.completed) row.classList.add('completed');

    const checkbox = document.createElement('div');
    checkbox.classList.add('task-checkbox');
    if (task.completed) checkbox.classList.add('checked');
    checkbox.onclick = () => toggleTaskCompletion(task.id, !task.completed);

    const content = document.createElement('div');
    content.classList.add('task-content');
    
    // Add Dropdown Toggle Icon if task has sub-tasks
    if (task.children && task.children.length > 0) {
        const toggleIcon = document.createElement('span');
        toggleIcon.classList.add('task-toggle-icon');
        toggleIcon.innerHTML = '▶';
        content.appendChild(toggleIcon);

        content.onclick = (e) => {
            // Prevent toggling if user is clicking on the description tooltip icon
            if (e.target.classList.contains('task-desc-icon') || e.target.classList.contains('task-desc-tooltip')) return;
            task.isCollapsed = !task.isCollapsed;
            wrapper.classList.toggle('collapsed');
            updateToggleAllButton();
        };
    }
    
    const title = document.createElement('span');
    title.classList.add('task-title');
    title.innerText = task.text;
    content.appendChild(title);

    if (task.description && task.description !== '') {
        const descIcon = document.createElement('span');
        descIcon.classList.add('task-desc-icon');
        descIcon.innerText = '☰';
        const tooltip = document.createElement('div');
        tooltip.classList.add('task-desc-tooltip');
        tooltip.innerText = task.description;
        content.appendChild(descIcon);
        content.appendChild(tooltip);
    }

    const actions = document.createElement('div');
    actions.classList.add('task-actions');
    
    if (task.level < 2) { 
        const addSubBtn = document.createElement('button');
        addSubBtn.classList.add('task-icon-btn');
        addSubBtn.innerText = '+';
        addSubBtn.onclick = () => showInputForm(wrapper, task.id, task.level + 1);
        actions.appendChild(addSubBtn);
    }

    const editBtn = document.createElement('button');
    editBtn.classList.add('task-icon-btn');
    editBtn.innerText = '✏️';
    editBtn.onclick = () => showInputForm(wrapper, task.parent_id, task.level, task);
    actions.appendChild(editBtn);
    
    const delBtn = document.createElement('button');
    delBtn.classList.add('task-icon-btn', 'danger');
    delBtn.innerText = '🗑️';
    delBtn.onclick = () => { if(confirm("Delete task?")) socket.emit('delete_todo', { list_id: currentListId, todo_id: task.id }); };
    actions.appendChild(delBtn);

    const dragHandle = document.createElement('button');
    dragHandle.classList.add('task-icon-btn');
    dragHandle.innerText = '=';
    dragHandle.style.cursor = 'grab';
    dragHandle.onmousedown = () => wrapper.setAttribute('draggable', 'true');
    dragHandle.onmouseup = () => wrapper.removeAttribute('draggable');
    dragHandle.onmouseleave = () => wrapper.removeAttribute('draggable');
    actions.appendChild(dragHandle);

    row.appendChild(checkbox);
    row.appendChild(content);
    row.appendChild(actions);
    wrapper.appendChild(row);

    // --- DRAG AND DROP EVENTS ---
    wrapper.ondragstart = (e) => {
        e.stopPropagation(); // Prevents dragging a subtask from triggering the main task!
        draggedTaskId = task.id;
        e.dataTransfer.effectAllowed = 'move';
        setTimeout(() => wrapper.classList.add('dragging'), 0);
    };

    wrapper.ondragend = (e) => {
        e.stopPropagation();
        draggedTaskId = null;
        wrapper.classList.remove('dragging');
        wrapper.removeAttribute('draggable');
        document.querySelectorAll('.drag-over-before, .drag-over-after, .drag-over-child').forEach(el => el.classList.remove('drag-over-before', 'drag-over-after', 'drag-over-child'));
    };

    row.ondragover = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (draggedTaskId === task.id) return;

        let isInvalid = false;
        let curr = task;
        const taskMap = {};
        allTasks.forEach(t => taskMap[t.id] = t);
        while (curr.parent_id) {
            if (curr.parent_id === draggedTaskId) { isInvalid = true; break; }
            curr = taskMap[curr.parent_id];
        }
        if (isInvalid) return;

        const rect = row.getBoundingClientRect();
        const y = e.clientY - rect.top;
        row.classList.remove('drag-over-before', 'drag-over-after', 'drag-over-child');

        if (y < rect.height * 0.25) { row.classList.add('drag-over-before'); dropType = 'before'; }
        else if (y > rect.height * 0.75) { row.classList.add('drag-over-after'); dropType = 'after'; }
        else {
            if (task.level < 2) { row.classList.add('drag-over-child'); dropType = 'child'; }
            else { row.classList.add('drag-over-after'); dropType = 'after'; }
        }
        dropTargetId = task.id;
    };

    row.ondragleave = () => row.classList.remove('drag-over-before', 'drag-over-after', 'drag-over-child');
    row.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); row.classList.remove('drag-over-before', 'drag-over-after', 'drag-over-child'); if (draggedTaskId && draggedTaskId !== task.id) handleDrop(draggedTaskId, task.id, dropType); };

    if (task.children.length > 0) {
        const childrenContainer = document.createElement('div');
        childrenContainer.classList.add('task-children');
        
        const childrenInner = document.createElement('div');
        childrenInner.classList.add('task-children-inner');
        task.children.forEach(child => childrenInner.appendChild(createTaskDOM(child)));
        
        childrenContainer.appendChild(childrenInner);
        wrapper.appendChild(childrenContainer);
    }

    return wrapper;
}

// --- HANDLE DRAG DROP LOGIC ---
function handleDrop(draggedId, targetId, type) {
    const draggedTask = allTasks.find(t => t.id === draggedId);
    const targetTask = targetId ? allTasks.find(t => t.id === targetId) : null;
    if (!draggedTask) return;

    let newParentId = null, newLevel = 0, siblings = [];

    const sortTasks = (a, b) => {
        const diff = (a.order || 0) - (b.order || 0);
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
    };

    if (type === 'root') {
        newParentId = null; newLevel = 0;
        siblings = allTasks.filter(t => !t.parent_id && t.id !== draggedId).sort(sortTasks);
        siblings.push(draggedTask);
    } else if (type === 'child' && targetTask) {
        newParentId = targetId; newLevel = targetTask.level + 1;
        targetTask.isCollapsed = false;
        siblings = allTasks.filter(t => t.parent_id === targetId && t.id !== draggedId).sort(sortTasks);
        siblings.push(draggedTask);
    } else if ((type === 'before' || type === 'after') && targetTask) {
            newParentId = targetTask.parent_id || null; newLevel = targetTask.level;
            // Safely compare parents (handles undefined vs null mismatches)
            siblings = allTasks.filter(t => (t.parent_id || null) === newParentId && t.id !== draggedId).sort(sortTasks);
        const targetIndex = siblings.findIndex(t => t.id === targetId);
        if (type === 'before') siblings.splice(targetIndex, 0, draggedTask);
        else siblings.splice(targetIndex + 1, 0, draggedTask);
    }

    draggedTask.parent_id = newParentId; draggedTask.level = newLevel;

    const updates = [];
    siblings.forEach((t, index) => {
        t.order = index;
        updates.push({ id: t.id, parent_id: t.parent_id, level: t.level, order: index });
    });

    function updateChildrenLevels(parentId, currentLevel) {
        const children = allTasks.filter(t => t.parent_id === parentId);
        children.forEach(child => {
            child.level = currentLevel + 1;
            updates.push({ id: child.id, parent_id: child.parent_id, level: child.level, order: child.order || 0 });
            updateChildrenLevels(child.id, child.level);
        });
    }
    updateChildrenLevels(draggedTask.id, draggedTask.level);

    socket.emit('reorder_todos', { list_id: currentListId, updates: updates });
    renderTree();
}

todoTree.ondragover = (e) => e.preventDefault();
todoTree.ondrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (draggedTaskId) handleDrop(draggedTaskId, null, 'root');
};

socket.on('todos_reordered', (data) => {
    if (data.list_id === currentListId) socket.emit('request_todos', currentListId);
});

// --- DYNAMIC INPUT FORM LOGIC ---
let activeForm = null;

mainAddBox.onclick = () => {
    mainAddBox.style.display = 'none';
    showInputForm(todoTree, null, 0, null, true);
};

function showInputForm(parentContainer, parentId, level, editingTask = null, isMain = false) {
    if (activeForm) activeForm.remove(); 

    // Dismiss quick add if active
    if (quickAddData) {
        document.getElementById('quick-add-toast')?.classList.remove('show');
        quickAddData = null;
    }

    const clone = inputTemplate.content.cloneNode(true);
    const formContainer = clone.querySelector('.task-input-form');
    // Store metadata so renderTree can restore it correctly
    formContainer.setAttribute('data-parent-id', parentId !== null ? parentId : 'null');
    let titleInput = clone.querySelector('.task-title-input');
    let descInput = clone.querySelector('.task-desc-input');
    const saveBtn = clone.querySelector('.save-task-btn');
    const cancelBtn = clone.querySelector('.cancel-task-btn');

    // --- INDENTATION FEATURE ---
    if (level > 0) {
        formContainer.style.marginLeft = `${level * 28}px`;
    }

    // --- CONVERT TO TEXTAREA FOR MULTI-LINE ---
    function toTextarea(input) {
        if (input && input.tagName.toLowerCase() === 'input') {
            const ta = document.createElement('textarea');
            ta.className = input.className;
            ta.placeholder = input.placeholder || '';
            ta.value = input.value;
            ta.rows = 1;
            input.parentNode.replaceChild(ta, input);
            return ta;
        }
        return input;
    }
    titleInput = toTextarea(titleInput);
    descInput = toTextarea(descInput);

    // Auto-resize logic
    function autoResize(ta) {
        ta.style.height = 'auto';
        ta.style.height = ta.scrollHeight + 'px';
    }
    titleInput.addEventListener('input', () => autoResize(titleInput));
    descInput.addEventListener('input', () => autoResize(descInput));

    if (editingTask) {
        titleInput.value = editingTask.text;
        descInput.value = editingTask.description || '';
    }

    parentContainer.appendChild(formContainer);
    
    // Trigger resize after attaching to DOM to get correct scrollHeight
    autoResize(titleInput);
    if (descInput.value) autoResize(descInput);
    
    titleInput.focus();
    activeForm = formContainer;

    const closeForm = () => {
        formContainer.remove();
        activeForm = null;
        if (isMain) mainAddBox.style.display = 'block';
    };

    cancelBtn.onclick = closeForm;

    const submitTask = async () => {
        const text = titleInput.value.trim();
        const desc = descInput.value.trim();
        if (text === '') { titleInput.focus(); return; }

        const encText = await encryptText(text);
        const encDesc = await encryptText(desc);

        if (editingTask) {
            socket.emit('update_todo', { list_id: currentListId, id: editingTask.id, text: encText, description: encDesc });
        } else {
            const siblings = allTasks.filter(t => t.parent_id === parentId);
            const maxOrder = siblings.length > 0 ? Math.max(...siblings.map(t => t.order || 0)) : -1;
            socket.emit('add_todo', { list_id: currentListId, parent_id: parentId, level: level, text: encText, description: encDesc, order: maxOrder + 1 });
            triggerQuickAdd(parentId, level); // Trigger the shortcut
        }
        closeForm();
    };

    saveBtn.onclick = submitTask;
    const handleKey = (e) => { 
        if (e.key === 'Enter' && !e.shiftKey) { 
            e.preventDefault(); 
            submitTask(); 
        } 
        if (e.key === 'Escape') closeForm(); 
    };
    titleInput.onkeydown = handleKey;
    descInput.onkeydown = handleKey;
}

// --- UTILITIES (Inline Rename & Context Menu) ---
function startInlineRename(element, id, emit_event) {
    const originalName = element.innerText;
    element.contentEditable = "true"; element.focus();
    const range = document.createRange(); range.selectNodeContents(element);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
    
    function finishRename() {
        element.contentEditable = "false";
        const newName = element.innerText.trim();
        if (newName !== '' && newName !== originalName) socket.emit(emit_event, { list_id: id, new_name: newName });
        else element.innerText = originalName;
        element.removeEventListener('blur', finishRename); element.removeEventListener('keydown', handleKey);
    }
    function handleKey(e) { if (e.key === 'Enter') { e.preventDefault(); element.blur(); } else if (e.key === 'Escape') { element.innerText = originalName; element.blur(); } }
    element.addEventListener('blur', finishRename); element.addEventListener('keydown', handleKey);
}

function showContextMenu(x, y, options) {
    contextMenu.innerHTML = '';
    options.forEach(opt => {
        const item = document.createElement('div');
        item.classList.add('context-menu-item');
        if (opt.class) item.classList.add(opt.class);
        item.innerText = opt.label;
        item.onclick = () => { opt.action(); contextMenu.style.display = 'none'; };
        contextMenu.appendChild(item);
    });
    contextMenu.style.display = 'block';
    const menuWidth = contextMenu.offsetWidth; const menuHeight = contextMenu.offsetHeight;
    contextMenu.style.left = (x + menuWidth > window.innerWidth ? x - menuWidth : x) + 'px';
    contextMenu.style.top = (y + menuHeight > window.innerHeight ? y - menuHeight : y) + 'px';
}
document.addEventListener('click', () => contextMenu.style.display = 'none');

// --- QUICK ADD LOGIC ---
const quickAddToast = document.createElement('div');
quickAddToast.id = 'quick-add-toast';
quickAddToast.innerHTML = 'Press <strong>Enter</strong> or <strong>Tab</strong> to add another task';
document.body.appendChild(quickAddToast);

function triggerQuickAdd(parentId, level) {
    quickAddData = { parentId, level, time: Date.now() };
    quickAddToast.classList.add('show');
    
    clearTimeout(quickAddTimer);
    quickAddTimer = setTimeout(() => {
        quickAddToast.classList.remove('show');
        quickAddData = null;
    }, 5000); // Popup disappears gracefully after 5 seconds
}

document.addEventListener('keydown', (e) => {
    if (quickAddData && (e.key === 'Enter' || e.key === 'Tab')) {
        // Prevent auto-triggering from the same keystroke that saved the task
        if (Date.now() - quickAddData.time < 300) return;

        // Prevent triggering if user is actively typing elsewhere
        const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
        if (activeTag === 'input' || activeTag === 'textarea') return; 
        
        e.preventDefault();
        const { parentId, level } = quickAddData;
        quickAddToast.classList.remove('show');
        quickAddData = null;
        clearTimeout(quickAddTimer);
        
        if (parentId) {
            const taskObj = allTasks.find(t => t.id === parentId);
            if (taskObj && taskObj.isCollapsed) {
                taskObj.isCollapsed = false;
                renderTree(); 
            }
        }
        
        // Find parent immediately before showing form to avoid detached DOM nodes
        const parentContainer = parentId ? (document.getElementById(`wrapper-${parentId}`) || todoTree) : todoTree;
        showInputForm(parentContainer, parentId, level, null, parentId === null);
    }
});