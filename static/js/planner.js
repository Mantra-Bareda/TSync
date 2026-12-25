const BASE = window.location.pathname.startsWith('/tsync') ? '/tsync' : '';
const socket = io(window.location.origin, { path: BASE + '/socket.io' });

// State
let currentPlanId = null;
let allNodes = [];
let activeNodeId = null;
let autoEditNewNode = false;
let nodeToEdit = null;
let quickAddTimer = null;
let quickAddData = null;
let currentViewMode = 'tree'; // 'tree' or 'kanban'
let draggedKanbanId = null;
let activeFilters = new Set();

// DOM Elements
const planList = document.getElementById('plan-list');
const newPlanBtn = document.getElementById('new-plan-btn');
const currentPlanTitle = document.getElementById('current-plan-title');
const planTree = document.getElementById('plan-tree');
const planHeader = document.getElementById('plan-header');
const nodeHeaderRow = document.getElementById('node-header-row');

const contextMenu = document.getElementById('context-menu');
const kanbanBoard = document.getElementById('kanban-board');
const toggleViewBtn = document.getElementById('toggle-view-btn');

// Create Quick Add Toast
const quickAddToast = document.createElement('div');
quickAddToast.id = 'quick-add-toast';
quickAddToast.innerHTML = 'Press <strong>Enter</strong> or <strong>Tab</strong> to add another step';
document.body.appendChild(quickAddToast);

// Initialization
document.addEventListener('DOMContentLoaded', () => {
    socket.emit('request_plans');
});

function triggerQuickAdd(parentId) {
    quickAddData = { parentId, time: Date.now() };
    quickAddToast.classList.add('show');
    
    clearTimeout(quickAddTimer);
    quickAddTimer = setTimeout(() => {
        quickAddToast.classList.remove('show');
        quickAddData = null;
    }, 5000);
}

document.addEventListener('keydown', async (e) => {
    if (quickAddData && (e.key === 'Enter' || e.key === 'Tab')) {
        if (Date.now() - quickAddData.time < 300) return;
        const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
        if (activeTag === 'input' || activeTag === 'textarea' || document.activeElement.isContentEditable) return; 
        
        e.preventDefault();
        const { parentId } = quickAddData;
        quickAddToast.classList.remove('show');
        quickAddData = null;
        clearTimeout(quickAddTimer);
        
        if (!currentPlanId) return;
        const encTitle = await encryptText("New Step");
        autoEditNewNode = true;
        socket.emit('add_plan_node', { plan_id: currentPlanId, parent_id: parentId, title: encTitle });
    }
});

planTree.addEventListener('click', async (e) => {
    // Clicking the empty space at the bottom adds a root node
    if (e.target === planTree) {
        if (!currentPlanId) return;
        const encTitle = await encryptText("New Step");
        autoEditNewNode = true;
        socket.emit('add_plan_node', { plan_id: currentPlanId, parent_id: null, title: encTitle });
    }
});

// Add Listener for the new Visualize All Roots button
document.getElementById('viz-plan-btn').onclick = () => openVisualization(null);

toggleViewBtn.onclick = () => {
    if (currentViewMode === 'tree') {
        currentViewMode = 'kanban';
        toggleViewBtn.innerText = 'Tree View';
        planTree.style.display = 'none';
        nodeHeaderRow.style.display = 'none';
        kanbanBoard.style.display = 'flex';
    } else {
        currentViewMode = 'tree';
        toggleViewBtn.innerText = 'Board View';
        planTree.style.display = 'flex';
        nodeHeaderRow.style.display = 'grid';
        kanbanBoard.style.display = 'none';
    }
    renderTree(); // Triggers a fresh draw of both modes
};

// --- FILTER LOGIC ---
function getCustomTags(desc) {
    if (!desc) return [];
    const matches = [...desc.matchAll(/%([^%]+)%/g)];
    return matches.slice(0, 3).map(m => m[1].trim());
}

document.getElementById('filter-plan-btn').onclick = (e) => {
    e.stopPropagation();
    const drop = document.getElementById('filter-dropdown');
    if (drop.style.display === 'none') {
        buildFilterDropdown();
        drop.style.display = 'flex';
    } else { drop.style.display = 'none'; }
};
document.addEventListener('click', (e) => {
    const drop = document.getElementById('filter-dropdown');
    if (drop && !e.target.closest('#filter-dropdown') && e.target.id !== 'filter-plan-btn') drop.style.display = 'none';
});

function buildFilterDropdown() {
    const dropdown = document.getElementById('filter-dropdown');
    dropdown.innerHTML = '';
    const tags = new Set(['important', 'routine', 'normal']);
    allNodes.forEach(n => getCustomTags(n.description).forEach(t => tags.add(t)));
    
    tags.forEach(tag => {
        const lbl = document.createElement('label');
        lbl.className = 'filter-item';
        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.checked = activeFilters.has(tag);
        cb.onchange = (e) => { if (e.target.checked) activeFilters.add(tag); else activeFilters.delete(tag); renderTree(); };
        lbl.appendChild(cb); lbl.appendChild(document.createTextNode(tag));
        dropdown.appendChild(lbl);
    });
    
    const clearBtn = document.createElement('button');
    clearBtn.className = 'action-btn'; clearBtn.style.padding = '4px 8px'; clearBtn.innerText = 'Clear Filters';
    clearBtn.onclick = () => { activeFilters.clear(); buildFilterDropdown(); renderTree(); };
    const act = document.createElement('div'); act.className = 'filter-actions'; act.appendChild(clearBtn); dropdown.appendChild(act);
}

// --- PLAN MANAGEMENT ---
newPlanBtn.onclick = () => {
    socket.emit('create_plan', { name: 'New Plan', category: 'Blank' });
};

// Double click blank space to create list
planList.addEventListener('dblclick', (e) => {
    if (e.target === planList) newPlanBtn.click();
});

socket.on('load_plans', (plans) => {
    planList.innerHTML = '';
    plans.forEach(p => addPlanToSidebar(p));
});

socket.on('plan_created', (plan) => {
    addPlanToSidebar(plan);
    selectPlan(plan.id, plan.name);
    
    // Automatically select the new plan and trigger inline rename natively
    const newPlanEl = document.getElementById(`plan-${plan.id}`);
    if (newPlanEl) {
        const nameDiv = newPlanEl.querySelector('.plan-name');
        if (nameDiv) startInlineRename(nameDiv, plan.id);
    }

    // Pre-populate templates based on category
    const templates = {
        'Coding': [{title: "Setup Repository"}, {title: "Database Design"}, {title: "API Development"}, {title: "Frontend UI"}],
        'Event': [{title: "Guest List & Invites"}, {title: "Venue Booking"}, {title: "Catering & Menu"}, {title: "Audio/Visual Setup"}],
        'Trip': [{title: "Book Flights"}, {title: "Reserve Hotel"}, {title: "Itinerary Planning"}, {title: "Packing List"}]
    };
    
    if (templates[plan.category]) {
        templates[plan.category].forEach(async (t) => {
            const encTitle = await encryptText(t.title);
            socket.emit('add_plan_node', { plan_id: plan.id, title: encTitle, parent_id: null });
        });
    }
});

socket.on('plan_renamed', (data) => {
    const planEl = document.getElementById(`plan-${data.plan_id}`);
    if (planEl) {
        const nameDiv = planEl.querySelector('.plan-name');
        if (nameDiv && !nameDiv.isContentEditable) nameDiv.innerText = data.new_name;
    }
    if (currentPlanId === data.plan_id) currentPlanTitle.innerText = data.new_name;
});

socket.on('plan_deleted', (plan_id) => {
    const planEl = document.getElementById(`plan-${plan_id}`);
    if (planEl) {
        planEl.classList.add('deleting');
        setTimeout(() => planEl.remove(), 400);
    }
    if (currentPlanId === plan_id) {
        currentPlanId = null;
        currentPlanTitle.innerText = 'Select a Plan';
        planHeader.style.display = 'none';
        nodeHeaderRow.style.display = 'none';
        planTree.innerHTML = '<div style="text-align: center; color: var(--muted-fg); margin-top: 50px;">Select or create a plan to start organizing your life.</div>';
    }
});

function startInlineRename(element, id) {
    const originalName = element.innerText;
    element.contentEditable = "true"; 
    element.focus();
    
    const range = document.createRange(); range.selectNodeContents(element);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
    
    function finishRename() {
        element.contentEditable = "false";
        const newName = element.innerText.trim();
        if (newName !== '' && newName !== originalName) socket.emit('rename_plan', { plan_id: id, new_name: newName });
        else element.innerText = originalName;
        element.removeEventListener('blur', finishRename); element.removeEventListener('keydown', handleKey);
    }
    function handleKey(e) { if (e.key === 'Enter') { e.preventDefault(); element.blur(); } else if (e.key === 'Escape') { element.innerText = originalName; element.blur(); } }
    element.addEventListener('blur', finishRename); element.addEventListener('keydown', handleKey);
}

function showContextMenu(x, y, options) {
    if (!contextMenu) return;
    contextMenu.innerHTML = '';
    options.forEach(opt => {
        const item = document.createElement('div');
        item.classList.add('context-menu-item');
        if (opt.class) item.classList.add(opt.class);
        
        // Render nested submenu if subItems array is provided
        if (opt.subItems) {
            item.classList.add('has-submenu');
            item.innerHTML = `<div style="display:flex; justify-content:space-between; align-items:center;">${opt.label} <span style="font-size:0.7em; opacity:0.6;">▶</span></div>`;
            const submenu = document.createElement('div');
            submenu.className = 'context-submenu';
            opt.subItems.forEach(subOpt => {
                const subItem = document.createElement('div');
                subItem.className = 'context-submenu-item';
                if (subOpt.class) subItem.classList.add(subOpt.class);
                subItem.innerHTML = subOpt.label;
                subItem.onclick = (e) => { e.stopPropagation(); subOpt.action(); contextMenu.style.display = 'none'; };
                submenu.appendChild(subItem);
            });
            item.appendChild(submenu);
        } else {
            item.innerHTML = opt.label;
            item.onclick = () => { opt.action(); contextMenu.style.display = 'none'; };
        }
        contextMenu.appendChild(item);
    });
    contextMenu.style.display = 'block';
    const menuWidth = contextMenu.offsetWidth; const menuHeight = contextMenu.offsetHeight;
    contextMenu.style.left = (x + menuWidth > window.innerWidth ? x - menuWidth : x) + 'px';
    contextMenu.style.top = (y + menuHeight > window.innerHeight ? y - menuHeight : y) + 'px';
}
document.addEventListener('click', () => { if (contextMenu) contextMenu.style.display = 'none'; });

function addPlanToSidebar(plan) {
    const div = document.createElement('div');
    div.className = 'plan-item';
    div.id = `plan-${plan.id}`;
    div.innerHTML = `<div class="plan-name">${plan.name}</div><div class="plan-badge">${plan.category}</div>`;
    div.onclick = () => { if (!div.querySelector('.plan-name').isContentEditable) selectPlan(plan.id, plan.name); };
    div.ondblclick = (e) => { e.stopPropagation(); startInlineRename(div.querySelector('.plan-name'), plan.id); };
    div.oncontextmenu = (e) => { e.preventDefault(); showContextMenu(e.pageX, e.pageY, [{ label: 'Rename', action: () => startInlineRename(div.querySelector('.plan-name'), plan.id) }, { label: 'Delete Plan', class: 'danger', action: () => { if(confirm("Delete plan and all its tasks?")) socket.emit('delete_plan', plan.id); } }]); };
    planList.appendChild(div);
}

function selectPlan(id, name) {
    currentPlanId = id;
    currentPlanTitle.innerText = name;
    document.querySelectorAll('.plan-item').forEach(el => el.classList.remove('active'));
    // Get the fresh name from the DOM in case it was edited locally before refresh
    const activeName = document.getElementById(`plan-${id}`)?.querySelector('.plan-name')?.innerText || name;
    document.getElementById(`plan-${id}`)?.classList.add('active');
    
    planHeader.style.display = 'block';
    
    if (currentViewMode === 'tree') {
        nodeHeaderRow.style.display = 'grid';
        planTree.style.display = 'flex';
    } else {
        kanbanBoard.style.display = 'flex';
    }
    activeNodeId = null;
    activeFilters.clear();
    
    socket.emit('request_plan_nodes', id);
}

// --- NODE TREE MANAGEMENT ---
socket.on('load_plan_nodes', async (data) => {
    if (data.plan_id !== currentPlanId) return;
    allNodes = [];
    for (let n of data.nodes) {
        n.title = await decryptText(n.title);
        n.description = await decryptText(n.description);
        n.isExpanded = false;
        allNodes.push(n);
    }
    renderTree();
});

socket.on('plan_node_added', async (node) => {
    if (node.plan_id !== currentPlanId) return;
    node.title = await decryptText(node.title);
    node.description = await decryptText(node.description);
    node.isExpanded = false;
    allNodes.push(node);
    if (autoEditNewNode) {
        nodeToEdit = node.id;
        autoEditNewNode = false;
    }
    renderTree();
    
    // Dynamically insert into Visualization Canvas if open!
    if (document.getElementById('viz-modal').style.display === 'flex' && window.vizNetwork) {
        const parentPos = window.vizNetwork.getPositions([node.parent_id])[node.parent_id];
        if (parentPos) {
            const pColors = { 'important': {b: '#F87171', s: 'rgba(248,113,113,0.8)'}, 'routine': {b: '#FBBF24', s: 'rgba(251,191,36,0.8)'}, 'normal': {b: '#4ADE80', s: 'rgba(74,222,128,0.8)'} };
            const p = pColors[node.priority || 'normal'] || pColors['normal'];
            const bg = '#8A8F98';
            try {
                window.vizNetwork.body.data.nodes.add({
                    id: node.id, label: node.title,
                    x: parentPos.x + 350, y: parentPos.y + (Math.random() * 80 - 40),
                    color: { background: bg, border: p.b, hover: { background: bg, border: '#ffffff' }, highlight: { background: bg, border: '#ffffff' } },
                    font: { color: '#ffffff', face: 'Inter', size: 16 }, shape: 'box', borderWidth: 2, shadow: { enabled: true, color: p.s, size: 20, x: 0, y: 0 },
                    margin: { top: 15, bottom: 15, left: 20, right: 20 }, title: `Status: TODO`
                });
                window.vizNetwork.body.data.edges.add({
                    from: node.parent_id, to: node.id,
                    color: { color: 'var(--border)', highlight: 'var(--primary)', hover: 'var(--primary)' }, width: 3, smooth: { type: 'dynamic' }, arrows: { to: { enabled: true, scaleFactor: 0.6 } }
                });
            } catch(e) {}
        }
    }
});

socket.on('plan_node_updated', async (data) => {
    const n = allNodes.find(x => x.id === data.id);
    if (n) {
        if (data.title) n.title = await decryptText(data.title);
        if (data.description) n.description = await decryptText(data.description);
        Object.assign(n, data);
        renderTree();
        
        // Dynamically update Visualization Canvas if open!
        if (document.getElementById('viz-modal').style.display === 'flex' && window.vizNetwork) {
            const colorMap = { 'todo': '#8A8F98', 'in_progress': '#5E6AD2', 'done': '#5D7052' };
            const pColors = { 'important': {b: '#F87171', s: 'rgba(248,113,113,0.8)'}, 'routine': {b: '#FBBF24', s: 'rgba(251,191,36,0.8)'}, 'normal': {b: '#4ADE80', s: 'rgba(74,222,128,0.8)'} };
            const bg = colorMap[n.status || 'todo'] || '#8A8F98';
            const p = pColors[n.priority || 'normal'] || pColors['normal'];
            let label = n.title;
            if (n.attachments && n.attachments.length > 0) label += '  📎';
            try {
                window.vizNetwork.body.data.nodes.update({
                    id: n.id, label: label,
                    color: { background: bg, border: p.b, hover: { background: bg, border: '#ffffff' }, highlight: { background: bg, border: '#ffffff' } },
                    shadow: { enabled: true, color: p.s, size: 20, x: 0, y: 0 },
                    title: `Status: ${(n.status || 'todo').replace('_', ' ').toUpperCase()}`
                });
            } catch(e) {}
        }
    }
});

socket.on('plan_nodes_deleted', (data) => {
    if (data.plan_id !== currentPlanId) return;
    allNodes = allNodes.filter(n => !data.node_ids.includes(n.id));
    renderTree();
    
    // Dynamically delete from Visualization Canvas if open!
    if (document.getElementById('viz-modal').style.display === 'flex' && window.vizNetwork) {
        try { data.node_ids.forEach(nid => window.vizNetwork.body.data.nodes.remove(nid)); } catch(e) {}
    }
});

document.getElementById('add-root-node-btn').onclick = async () => {
    if (!currentPlanId) return;
    const encTitle = await encryptText("New Step");
    autoEditNewNode = true;
    socket.emit('add_plan_node', { plan_id: currentPlanId, parent_id: null, title: encTitle });
};

// Helper to limit hierarchy
function getNodeDepth(nodeId) {
    let depth = 0;
    let curr = allNodes.find(n => n.id === nodeId);
    while (curr && curr.parent_id) {
        depth++;
        curr = allNodes.find(n => n.id === curr.parent_id);
    }
    return depth;
}

function getRootNode(nodeId) {
    let curr = allNodes.find(n => n.id === nodeId);
    while (curr && curr.parent_id) curr = allNodes.find(n => n.id === curr.parent_id);
    return curr;
}

// Helper to parse Markdown securely
function parseMarkdown(text) {
    if (!text) return '<em style="color: var(--muted-fg)">No description. Click Edit to add notes, links, or markdown.</em>';
    // Escape HTML first to prevent XSS attacks
    let html = text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    // Convert custom tags into highlighted badges
    html = html.replace(/%([^%]+)%/g, '<span style="color: var(--primary); font-weight: bold; background: var(--muted); padding: 2px 6px; border-radius: 4px;">%$1%</span>');
    html = html.replace(/```([\s\S]*?)```/g, '<pre><code>$1</code></pre>');
    html = html.replace(/`(.*?)`/g, '<code>$1</code>');
    html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/\*(.*?)\*/g, '<em>$1</em>');
    html = html.replace(/\[(.*?)\]\((.*?)\)/g, '<a href="$2" target="_blank" style="color: var(--primary); text-decoration: underline;">$1</a>');
    return html;
}

function renderTree() {
    planTree.innerHTML = '';
    if (currentViewMode === 'tree') {
        if (activeFilters.size > 0) {
            let filtered = allNodes.filter(n => {
                if (activeFilters.has(n.priority || 'normal')) return true;
                return getCustomTags(n.description).some(t => activeFilters.has(t));
            });
            const pMap = { 'important': 3, 'routine': 2, 'normal': 1 };
            filtered.sort((a,b) => { const diff = (pMap[b.priority || 'normal'] || 1) - (pMap[a.priority || 'normal'] || 1); return diff !== 0 ? diff : a.id.localeCompare(b.id); });
            filtered.forEach(node => planTree.appendChild(createNodeDOM(node, true)));
        } else {
            const rootNodes = allNodes.filter(n => !n.parent_id);
            rootNodes.forEach(node => planTree.appendChild(createNodeDOM(node, false)));
        }
    }
    renderKanban();
}

function renderKanban() {
    if (!kanbanBoard) return;
    kanbanBoard.innerHTML = '';

    const cols = [
        { id: 'todo', title: 'To Do' },
        { id: 'in_progress', title: 'Working On' },
        { id: 'done', title: 'Done' }
    ];

    const priorityMap = { 'important': 3, 'routine': 2, 'normal': 1 };

    cols.forEach(col => {
        const columnDiv = document.createElement('div');
        columnDiv.className = 'kanban-column';
        
        // Drag and Drop Zone Logic (X-axis Status Change Only)
        columnDiv.addEventListener('dragover', (e) => {
            e.preventDefault();
            columnDiv.classList.add('drag-over');
        });
        columnDiv.addEventListener('dragleave', () => {
            columnDiv.classList.remove('drag-over');
        });
        columnDiv.addEventListener('drop', (e) => {
            e.preventDefault();
            columnDiv.classList.remove('drag-over');
            if (draggedKanbanId) {
                const draggedNode = allNodes.find(n => n.id === draggedKanbanId);
                if (draggedNode && draggedNode.status !== col.id) socket.emit('update_plan_node', { id: draggedKanbanId, status: col.id });
                draggedKanbanId = null;
            }
        });
        
        let kNodes = allNodes;
        if (activeFilters.size > 0) {
            kNodes = allNodes.filter(n => activeFilters.has(n.priority || 'normal') || getCustomTags(n.description).some(t => activeFilters.has(t)));
        }
        const colNodes = kNodes.filter(n => (n.status || 'todo') === col.id);
        colNodes.sort((a, b) => (priorityMap[b.priority || 'normal'] || 1) - (priorityMap[a.priority || 'normal'] || 1));

        const header = document.createElement('div');
        header.className = 'kanban-column-header';
        header.innerHTML = `<h3>${col.title}</h3><span class="kanban-count">${colNodes.length}</span>`;
        columnDiv.appendChild(header);

        const cardsContainer = document.createElement('div');
        cardsContainer.className = 'kanban-cards';

        colNodes.forEach(node => {
            const card = document.createElement('div');
            card.className = 'kanban-card';
            card.dataset.priority = node.priority || 'normal';
            let attachHtml = (node.attachments && node.attachments.length > 0) ? '📎' : '';
            let cTagsHtml = getCustomTags(node.description).map(t => `<span class="custom-tag-badge">${t}</span>`).join('');
            card.innerHTML = `<div class="kanban-card-title">${node.title} ${attachHtml} ${cTagsHtml}</div><div class="kanban-card-meta">${node.due_date ? `<span>📅 ${new Date(node.due_date).toLocaleDateString()}</span>` : ''}</div>`;
            
            // Allow Dragging
            card.draggable = true;
            card.addEventListener('dragstart', (e) => {
                e.stopPropagation();
                draggedKanbanId = node.id;
                card.style.opacity = '0.5';
            });
            card.addEventListener('dragend', () => {
                card.style.opacity = '1';
                document.querySelectorAll('.kanban-column').forEach(c => c.classList.remove('drag-over'));
            });

            // Kanban Right Click Menu
            card.oncontextmenu = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const menuOpts = [];
                
                menuOpts.push({
                    label: '✏️ Rename Step',
                    action: () => {
                        const titleEl = card.querySelector('.kanban-card-title');
                        const originalName = titleEl.innerText.replace(' 📎', '').trim();
                        titleEl.contentEditable = "true";
                        titleEl.focus();
                        const range = document.createRange(); range.selectNodeContents(titleEl);
                        const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
                        
                        const finishRename = async () => {
                            titleEl.contentEditable = "false";
                            const newName = titleEl.innerText.replace(' 📎', '').trim();
                            if (newName !== '' && newName !== originalName) {
                                const encTitle = await encryptText(newName);
                                socket.emit('update_plan_node', { id: node.id, title: encTitle });
                            } else titleEl.innerHTML = `${originalName} ${attachHtml}`;
                            titleEl.removeEventListener('blur', finishRename); titleEl.removeEventListener('keydown', handleKey);
                        };
                        const handleKey = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); titleEl.blur(); } else if (ev.key === 'Escape') { titleEl.innerHTML = `${originalName} ${attachHtml}`; titleEl.blur(); } };
                        titleEl.addEventListener('blur', finishRename); titleEl.addEventListener('keydown', handleKey);
                    }
                });

                if (node.attachments && node.attachments.length > 0) {
                    const att = node.attachments[node.attachments.length - 1];
                    const proxyUrl = `${BASE}/proxy_file?url=${encodeURIComponent(att.url)}&name=${encodeURIComponent(att.name || 'file')}&public_id=${encodeURIComponent(att.public_id || '')}&res_type=${encodeURIComponent(att.resource_type || '')}&action=inline`;
                    let previewHtml = (att.type === 'image') 
                        ? `<div style="text-align:center; padding: 5px;"><img src="${proxyUrl}" style="max-width:160px; max-height:120px; border-radius:6px; border: 1px solid var(--border); object-fit: contain;"></div>`
                        : `<div style="text-align:center; font-weight:600; padding: 10px; max-width: 200px; white-space: normal;">📄 ${att.name || 'PDF Document'}</div>`;
                    
                    menuOpts.push({ label: '📎 Show File', subItems: [{ label: previewHtml + `<div style="text-align:center; font-size: 0.8rem; color: var(--primary); margin-top: 5px;">Click to ${att.type === 'image' ? 'Open' : 'Download'}</div>`, action: () => window.open(proxyUrl, '_blank') }] });
                }

                if (getNodeDepth(node.id) < 4) {
                    menuOpts.push({
                        label: '➕ Add Sub-Step',
                        action: async () => {
                            const encTitle = await encryptText("New Sub-Step");
                            socket.emit('add_plan_node', { plan_id: currentPlanId, parent_id: node.id, title: encTitle });
                        }
                    });
                }

                menuOpts.push({ label: '🗑️ Delete Step', class: 'danger', action: () => { if (confirm("Delete this step from project?")) socket.emit('delete_plan_node', { plan_id: currentPlanId, node_id: node.id }); } });
                showContextMenu(e.pageX, e.pageY, menuOpts);
            };
            
            cardsContainer.appendChild(card);
        });
        columnDiv.appendChild(cardsContainer);
        kanbanBoard.appendChild(columnDiv);
    });
}

function createNodeDOM(node, flatMode = false) {
    const wrapper = document.createElement('div');
    wrapper.className = `node-wrapper ${node.isExpanded ? 'expanded' : ''}`;
    
    const children = allNodes.filter(n => n.parent_id === node.id);
    
    const row = document.createElement('div');
    row.className = `node-row ${activeNodeId === node.id ? 'selected' : ''}`;
    row.dataset.priority = node.priority || 'normal';

    const menuOptions = [
        { label: 'Edit Name', action: () => triggerEdit() },
        { label: 'Delete Step', class: 'danger', action: () => {
            if (confirm("Delete this step and all its sub-steps?"))
                socket.emit('delete_plan_node', { plan_id: currentPlanId, node_id: node.id });
        }}
    ];

    if (!flatMode && !node.parent_id) menuOptions.unshift({ label: 'Visualize', action: () => openVisualization(node.id) });

    // Right-Click Context Menu for Row
    row.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        showContextMenu(e.pageX, e.pageY, menuOptions);
    };

    // Title Cell
    const titleCell = document.createElement('div');
    titleCell.className = 'node-title-cell';
    
    if (!flatMode) {
        const toggleBtn = document.createElement('div');
        toggleBtn.className = `node-toggle ${node.isExpanded ? 'open' : ''}`;
        toggleBtn.innerHTML = children.length > 0 ? '▶' : '•';
        toggleBtn.onclick = (e) => {
            e.stopPropagation();
            if (children.length > 0) { node.isExpanded = !node.isExpanded; renderTree(); }
        };
        titleCell.appendChild(toggleBtn);
    }

    // --- Attachment Dot & Preview Tooltip ---
    if (node.attachments && node.attachments.length > 0) {
        const att = node.attachments[node.attachments.length - 1]; // get latest attachment
        const dot = document.createElement('div');
        dot.className = 'node-attachment-dot';
        
        const safeUrl = encodeURIComponent(att.url);
        const safeName = encodeURIComponent(att.name || 'file');
        const safePubId = encodeURIComponent(att.public_id || '');
        const resType = encodeURIComponent(att.resource_type || '');
        const proxyUrl = `${BASE}/proxy_file?url=${safeUrl}&name=${safeName}&public_id=${safePubId}&res_type=${resType}&action=inline`;

        const tooltip = document.createElement('div');
        tooltip.className = 'attachment-tooltip';
        if (att.type === 'image') tooltip.innerHTML = `<img src="${proxyUrl}" alt="Preview">`;
        else tooltip.innerHTML = `<div style="padding: 10px; font-size:0.8rem; font-weight: 600; color: var(--foreground); white-space: nowrap;">📄 ${att.name || 'PDF Document'}</div>`;
        
        dot.appendChild(tooltip);
        dot.onclick = (e) => { e.stopPropagation(); window.open(proxyUrl, '_blank'); };
        titleCell.appendChild(dot);
    }

    const titleWrapper = document.createElement('div');
    titleWrapper.style.display = 'flex';
    titleWrapper.style.flexDirection = 'column';

    if (flatMode) {
        const root = getRootNode(node.id);
        const contextEl = document.createElement('div');
        contextEl.className = 'flat-context';
        contextEl.innerText = node.parent_id ? `Main Task: ${root.title}` : `Main Task: (Its main task)`;
        titleWrapper.appendChild(contextEl);
    }

    const titleText = document.createElement('span');
    titleText.innerText = node.title || 'Untitled Step';
    
    const triggerEdit = () => {
        const originalName = titleText.innerText;
        titleText.contentEditable = "true";
        titleText.focus();
        const range = document.createRange(); range.selectNodeContents(titleText);
        const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
        
        const finishRename = async () => {
            titleText.contentEditable = "false";
            const newName = titleText.innerText.trim();
            if (newName !== '' && newName !== originalName) {
                const encTitle = await encryptText(newName);
                socket.emit('update_plan_node', { id: node.id, title: encTitle });
            } else titleText.innerText = originalName;
            titleText.removeEventListener('blur', finishRename); titleText.removeEventListener('keydown', handleKey);
            triggerQuickAdd(node.parent_id); // Show popup to easily chain-add siblings!
        };
        const handleKey = (e) => { if (e.key === 'Enter') { e.preventDefault(); titleText.blur(); } else if (e.key === 'Escape') { titleText.innerText = originalName; titleText.blur(); } };
        titleText.addEventListener('blur', finishRename); titleText.addEventListener('keydown', handleKey);
    };

    // Inline Edit for Title
    titleText.ondblclick = (e) => {
        e.stopPropagation();
        triggerEdit();
    };

    // Double click blank space to add sub-task
    titleCell.ondblclick = async (e) => {
        e.stopPropagation();
        if (getNodeDepth(node.id) >= 4) return;
        const encTitle = await encryptText("New Sub-Step");
        node.isExpanded = true; 
        autoEditNewNode = true;
        socket.emit('add_plan_node', { plan_id: currentPlanId, parent_id: node.id, title: encTitle });
    };

    if (nodeToEdit === node.id) {
        nodeToEdit = null;
        setTimeout(triggerEdit, 50); // slight delay to allow rendering into DOM
    }

    const tagsWrapper = document.createElement('div');
    tagsWrapper.style.display = 'flex'; tagsWrapper.style.alignItems = 'center';
    tagsWrapper.appendChild(titleText);
    getCustomTags(node.description).forEach(t => {
        const bdg = document.createElement('span'); bdg.className = 'custom-tag-badge'; bdg.innerText = t; tagsWrapper.appendChild(bdg);
    });
    titleWrapper.appendChild(tagsWrapper);
    titleCell.appendChild(titleWrapper);
    
    if (!flatMode && getNodeDepth(node.id) < 4) {
        const addSubBtn = document.createElement('button');
        addSubBtn.className = 'icon-btn-small';
        addSubBtn.innerHTML = '+';
        addSubBtn.onclick = async (e) => {
            e.stopPropagation();
            const encTitle = await encryptText("New Sub-Step");
            node.isExpanded = true; // Auto expand parent
            autoEditNewNode = true;
            socket.emit('add_plan_node', { plan_id: currentPlanId, parent_id: node.id, title: encTitle });
        };
        titleCell.appendChild(addSubBtn);
    }

    // Status Cell
    const statusCell = document.createElement('div');
    statusCell.className = `node-status status-${node.status || 'todo'}`;
    statusCell.innerText = (node.status || 'todo') === 'in_progress' ? 'WORKING ON' : (node.status || 'todo').toUpperCase();
    
    // Cycle Status on Click
    statusCell.onclick = (e) => {
        e.stopPropagation();
        const cycle = { 'todo': 'in_progress', 'in_progress': 'done', 'done': 'todo' };
        socket.emit('update_plan_node', { id: node.id, status: cycle[node.status || 'todo'] });
    };

    // Dates
    const startCell = document.createElement('div');
    startCell.className = 'node-date';
    startCell.innerText = node.start_date ? new Date(node.start_date).toLocaleDateString() : '-';
    startCell.title = "Double click to edit Start Date";

    const dueCell = document.createElement('div');
    dueCell.className = 'node-date';
    dueCell.innerText = node.due_date ? new Date(node.due_date).toLocaleDateString() : '-';
    dueCell.title = "Double click to edit Due Date";

    // Inline Editor Generator for Dates
    function setupDateEdit(cell, field) {
        cell.ondblclick = (e) => {
            e.stopPropagation();
            const input = document.createElement('input');
            input.type = 'date';
            input.className = 'date-edit-input';
            if (node[field]) input.value = node[field];
            
            cell.innerHTML = ''; cell.appendChild(input);
            input.focus();
            if(typeof input.showPicker === 'function') input.showPicker();
            
            const saveDate = () => {
                if (input.value !== (node[field] || '')) socket.emit('update_plan_node', { id: node.id, [field]: input.value });
                else renderTree();
            };
            input.onchange = saveDate; input.onblur = saveDate;
        };
    }
    setupDateEdit(startCell, 'start_date');
    setupDateEdit(dueCell, 'due_date');

    // Action Delete Cell
    const actionCell = document.createElement('div');
    actionCell.style.display = 'flex';
    actionCell.style.gap = '8px';
    actionCell.style.justifyContent = 'center';

    // --- Upload Button ---
    const uploadBtn = document.createElement('button');
    uploadBtn.className = 'icon-btn-small';
    uploadBtn.innerHTML = '📎';
    uploadBtn.title = "Attach Image/PDF (Max 5MB)";
    uploadBtn.onclick = (e) => {
        e.stopPropagation();
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = 'image/*,.pdf';
        fileInput.onchange = async (evt) => {
            const file = evt.target.files[0];
            if (!file) return;
            if (file.size > 5 * 1024 * 1024) { alert("File size must be less than 5MB!"); return; }
            
            uploadBtn.innerHTML = '⏳'; uploadBtn.disabled = true;
            
            const formData = new FormData();
            formData.append('file', file);
            formData.append('file_type', file.type.startsWith('image/') ? 'image' : 'pdf');
            
            try {
                const response = await fetch(BASE + '/upload', { method: 'POST', body: formData });
                const data = await response.json();
                if (data.url) {
                    const attachments = node.attachments || [];
                    attachments.push({ url: data.url, name: file.name, type: data.type, public_id: data.public_id, resource_type: data.resource_type });
                    socket.emit('update_plan_node', { id: node.id, attachments: attachments });
                }
            } catch (err) { alert("Upload failed."); } 
            finally { uploadBtn.innerHTML = '📎'; uploadBtn.disabled = false; }
        };
        fileInput.click();
    };

    const delBtn = document.createElement('button');
    delBtn.className = 'icon-btn-small danger';
    delBtn.style.color = 'var(--destructive)'; delBtn.style.borderColor = 'transparent';
    delBtn.innerHTML = '🗑️';
    delBtn.title = "Delete Step";
    delBtn.onclick = (e) => { e.stopPropagation(); if (confirm("Delete this step and all its sub-steps?")) socket.emit('delete_plan_node', { plan_id: currentPlanId, node_id: node.id }); };
    
    actionCell.appendChild(uploadBtn);
    actionCell.appendChild(delBtn);

    row.appendChild(titleCell);
    row.appendChild(statusCell);
    row.appendChild(startCell);
    row.appendChild(dueCell);
    row.appendChild(actionCell);
    wrapper.appendChild(row);

    // --- DESCRIPTION DROPDOWN ACCORDION ---
    const descDropdown = document.createElement('div');
    descDropdown.className = `node-details-dropdown ${node.isDescOpen ? 'open' : ''}`;
    
    const descHeader = document.createElement('div');
    descHeader.className = 'node-details-header';
    
    const titleSpan = document.createElement('span');
    titleSpan.style.fontWeight = '700'; titleSpan.style.color = 'var(--muted-fg)'; titleSpan.style.fontSize = '0.75rem'; titleSpan.style.letterSpacing = '0.5px'; titleSpan.style.textTransform = 'uppercase';
    titleSpan.innerText = '📝 Details & Notes';
    
    const headerControls = document.createElement('div');
    headerControls.style.display = 'flex';
    headerControls.style.gap = '10px';
    headerControls.style.alignItems = 'center';

    const priorityContainer = document.createElement('div');
    priorityContainer.style.display = 'flex';
    priorityContainer.style.gap = '6px';
    
    ['important', 'routine', 'normal'].forEach(p => {
        const btn = document.createElement('button');
        btn.className = `priority-btn ${((node.priority || 'normal') === p) ? 'active-' + p : ''}`;
        btn.innerText = p.charAt(0).toUpperCase() + p.slice(1);
        btn.onclick = (e) => {
            e.stopPropagation();
            if ((node.priority || 'normal') !== p) {
                socket.emit('update_plan_node', { id: node.id, priority: p });
            }
        };
        priorityContainer.appendChild(btn);
    });
    
    const editDescBtn = document.createElement('button');
    editDescBtn.className = 'icon-btn-small';
    editDescBtn.innerHTML = '✏️';
    editDescBtn.title = "Edit Markdown";
    
    headerControls.appendChild(priorityContainer);
    headerControls.appendChild(editDescBtn);
    descHeader.appendChild(titleSpan);
    descHeader.appendChild(headerControls);
    
    const readModeDiv = document.createElement('div');
    readModeDiv.className = 'md-read-mode';
    readModeDiv.innerHTML = parseMarkdown(node.description);
    
    const editModeDiv = document.createElement('div');
    editModeDiv.className = 'md-edit-mode';
    editModeDiv.style.display = 'none';
    
    const textarea = document.createElement('textarea');
    textarea.className = 'md-textarea';
    textarea.placeholder = "Support markdown: **bold**, *italic*, `code`, link";
    textarea.value = node.description || '';
    
    const actionsDiv = document.createElement('div');
    actionsDiv.className = 'md-actions';
    
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'action-btn';
    cancelBtn.style.background = 'transparent';
    cancelBtn.style.border = '1px solid var(--border)';
    cancelBtn.style.color = 'var(--foreground)';
    cancelBtn.innerText = 'Cancel';
    
    const saveBtn = document.createElement('button');
    saveBtn.className = 'action-btn';
    saveBtn.innerText = 'Save';
    
    actionsDiv.appendChild(cancelBtn);
    actionsDiv.appendChild(saveBtn);
    
    const mdHelper = document.createElement('div');
    mdHelper.style = "font-size:0.8rem; color:var(--primary); margin-top:10px; font-weight:600;";
    mdHelper.innerText = "💡 Highlighted Note: to add custom tag %<custom tag>%";
    
    editModeDiv.appendChild(textarea);
    editModeDiv.appendChild(mdHelper);
    editModeDiv.appendChild(actionsDiv);
    
    descDropdown.appendChild(descHeader);
    descDropdown.appendChild(readModeDiv);
    descDropdown.appendChild(editModeDiv);
    
    editDescBtn.onclick = (e) => {
        e.stopPropagation();
        readModeDiv.style.display = 'none';
        editDescBtn.style.display = 'none';
        editModeDiv.style.display = 'flex';
        textarea.value = node.description || '';
        textarea.focus();
        textarea.selectionStart = textarea.value.length; // Move cursor to end naturally
    };
    
    cancelBtn.onclick = (e) => {
        e.stopPropagation();
        editModeDiv.style.display = 'none';
        readModeDiv.style.display = 'block';
        editDescBtn.style.display = 'block';
    };
    
    saveBtn.onclick = async (e) => {
        e.stopPropagation();
        const newDesc = textarea.value.trim();
        const encDesc = await encryptText(newDesc);
        socket.emit('update_plan_node', { id: node.id, description: encDesc });
        node.description = newDesc; // Optimistically update locally for speed
        readModeDiv.innerHTML = parseMarkdown(node.description);
        editModeDiv.style.display = 'none';
        readModeDiv.style.display = 'block';
        editDescBtn.style.display = 'block';
    };
    
    // Open the dropdown accordion when clicking the row
    row.onclick = (e) => {
        // Ignore if clicking inputs, buttons, or select dropdowns
        if (['INPUT', 'BUTTON', 'SELECT'].includes(e.target.tagName)) return;
        node.isDescOpen = !node.isDescOpen;
        descDropdown.classList.toggle('open', node.isDescOpen);
    };

    wrapper.appendChild(descDropdown);

    if (!flatMode && children.length > 0) {
        const childContainer = document.createElement('div');
        childContainer.className = 'node-children';
        children.forEach(c => childContainer.appendChild(createNodeDOM(c)));
        wrapper.appendChild(childContainer);
    }

    return wrapper;
}

// --- VISUALIZATION LOGIC ---
function openVisualization(rootId = null) {
    const roots = rootId ? [allNodes.find(n => n.id === rootId)] : allNodes.filter(n => !n.parent_id);
    if (roots.length === 0) return;

    document.getElementById('viz-title').innerText = rootId ? `Visualizing: ${roots[0].title}` : `Visualizing Plan: ${currentPlanTitle.innerText}`;
    document.getElementById('viz-modal').style.display = 'flex';

    function renderNetwork() {
        const container = document.getElementById('viz-network-container');
        container.innerHTML = '';
        const nodes = [];
        const edges = [];
        
        window.vizIdealPositions = {};
        window.vizCollapsedNodes = new Set();
        
        // Thematic colors matching statuses
        const colorMap = { 'todo': '#8A8F98', 'in_progress': '#5E6AD2', 'done': '#5D7052' };
        const pColors = { 'important': {b: '#F87171', s: 'rgba(248,113,113,0.8)'}, 'routine': {b: '#FBBF24', s: 'rgba(251,191,36,0.8)'}, 'normal': {b: '#4ADE80', s: 'rgba(74,222,128,0.8)'} };

        let currentY = 0;

        // We calculate X and Y manually so the tree perfectly formats ONCE, 
        // but applies absolutely 0 physics restrictions, allowing you to drag anywhere on X or Y axis!
        function traverse(nId, depth) {
            const n = allNodes.find(x => x.id === nId);
            if(!n) return;
            
            const children = allNodes.filter(x => x.parent_id === nId);
            let myY;

            if (children.length === 0) {
                myY = currentY;
                currentY += 120;
            } else {
                let startY = currentY;
                children.forEach(child => {
                    edges.push({
                        from: nId,
                        to: child.id,
                        color: { color: 'var(--border)', highlight: 'var(--primary)', hover: 'var(--primary)' },
                        width: 3,
                        smooth: { type: 'dynamic' }, // The magic property that enables curvy lines that adapt when moved!
                        arrows: { to: { enabled: true, scaleFactor: 0.6 } }
                    });
                    traverse(child.id, depth + 1);
                });
                let endY = currentY - 120;
                myY = (startY + endY) / 2;
            }

            const bg = colorMap[n.status || 'todo'] || '#8A8F98';
            const p = pColors[n.priority || 'normal'] || pColors['normal'];

            let label = n.title;
            if (n.attachments && n.attachments.length > 0) label += '  📎'; // Attachment Indicator!

            nodes.push({
                id: n.id,
                label: label,
                x: depth * 350,
                y: myY,
                color: { 
                    background: bg, 
                    border: p.b,
                    hover: { background: bg, border: '#ffffff' }, // Animation Hover Fix
                    highlight: { background: bg, border: '#ffffff' }
                },
                font: { color: '#ffffff', face: 'Inter', size: 16 }, // Always visible text Fix
                shape: 'box',
                borderWidth: 2,
                shadow: { enabled: true, color: p.s, size: 20, x: 0, y: 0 },
                margin: { top: 15, bottom: 15, left: 20, right: 20 },
                title: `Status: ${(n.status || 'todo').replace('_', ' ').toUpperCase()}` // Tooltip on hover
            });
            
            window.vizIdealPositions[n.id] = { x: depth * 350, y: myY };
        }
        roots.forEach(r => traverse(r.id, 0));

        // Passing raw arrays natively circumvents potential DataSet constructor errors
        const data = { nodes: nodes, edges: edges };
        const options = {
            physics: false, // Absolutely NO axis restrictions. Free move everywhere!
            interaction: { dragNodes: true, dragView: true, zoomView: true, hover: true }
        };
        
        // Smooth Manual Bezier Interpolator!
        function animate(start, end, onUpdate, onComplete) {
            let startTime = null;
            const duration = 300; 
            function step(timestamp) {
                if (!startTime) startTime = timestamp;
                const progress = Math.min((timestamp - startTime) / duration, 1);
                const ease = progress < 0.5 ? 4 * progress * progress * progress : 1 - Math.pow(-2 * progress + 2, 3) / 2;
                onUpdate(start + (end - start) * ease);
                if (progress < 1) requestAnimationFrame(step);
                else if (onComplete) onComplete();
            }
            requestAnimationFrame(step);
        }

        // Wait a fraction of a second so display:flex can paint dimensions before vis maps the canvas
        setTimeout(() => {
            window.vizNetwork = new vis.Network(container, data, options);
            const network = window.vizNetwork;
            
            // Track dragged manual positions so animations always return to where you dropped them
            network.on("dragEnd", function (params) {
                if (params.nodes.length > 0) {
                    const positions = network.getPositions(params.nodes);
                    params.nodes.forEach(id => { if (window.vizIdealPositions[id]) window.vizIdealPositions[id] = positions[id]; });
                }
            });

            // Setup the Overlay Collapse Button
            const overlayBtn = document.createElement('div');
            overlayBtn.className = 'viz-collapse-btn';
            overlayBtn.style.display = 'none';
            container.appendChild(overlayBtn);
            
            let hoveredNode = null;

            network.on("hoverNode", function (params) {
                hoveredNode = params.node;
                container.style.cursor = 'pointer';
                const children = allNodes.filter(x => x.parent_id === hoveredNode);
                if (children.length > 0) {
                    const isCollapsed = window.vizCollapsedNodes.has(hoveredNode);
                    overlayBtn.innerText = isCollapsed ? 'Open' : 'Close';
                    overlayBtn.style.display = 'flex';
                    overlayBtn.dataset.nodeId = hoveredNode;
                    updateOverlayPosition();
                } else overlayBtn.style.display = 'none';
            });

            network.on("blurNode", () => {
                hoveredNode = null;
                container.style.cursor = 'default';
                setTimeout(() => { if (!overlayBtn.matches(':hover')) overlayBtn.style.display = 'none'; }, 100);
            });

            network.on("dragging", updateOverlayPosition);
            network.on("zoom", updateOverlayPosition);
            function updateOverlayPosition() {
                const activeId = overlayBtn.dataset.nodeId;
                if (activeId && overlayBtn.style.display !== 'none') {
                    const pos = network.getPositions([activeId])[activeId];
                    if (pos) {
                        const domPos = network.canvasToDOM(pos);
                        overlayBtn.style.left = domPos.x + 'px';
                        overlayBtn.style.top = (domPos.y - 35) + 'px';
                    }
                }
            }

            // Handle Collapse Click with Tween Engine!
            overlayBtn.onclick = () => {
                const targetNodeId = overlayBtn.dataset.nodeId;
                if (!targetNodeId) return;
                const isCollapsed = window.vizCollapsedNodes.has(targetNodeId);
                const parentPos = network.getPositions([targetNodeId])[targetNodeId];
                const descendantsToAnimate = [], edgesToToggle = [];
                
                function getVisibleDescendants(id) {
                    const children = allNodes.filter(n => n.parent_id === id);
                    children.forEach(c => {
                        descendantsToAnimate.push(c.id);
                        network.body.data.edges.get({ filter: e => e.to === c.id }).forEach(e => edgesToToggle.push(e.id));
                        if (!window.vizCollapsedNodes.has(c.id)) getVisibleDescendants(c.id);
                    });
                }
                
                if (isCollapsed) {
                    window.vizCollapsedNodes.delete(targetNodeId);
                    overlayBtn.innerText = 'Close';
                    getVisibleDescendants(targetNodeId);
                    network.body.data.nodes.update(descendantsToAnimate.map(id => ({ id, hidden: false })));
                    network.body.data.edges.update(edgesToToggle.map(id => ({ id, hidden: false })));
                    animate(0, 1, (progress) => {
                        const posUpdates = descendantsToAnimate.map(id => {
                            const ideal = window.vizIdealPositions[id] || {x: 0, y: 0};
                            return { id, x: parentPos.x + (ideal.x - parentPos.x) * progress, y: parentPos.y + (ideal.y - parentPos.y) * progress };
                        });
                        network.body.data.nodes.update(posUpdates);
                    });
                } else {
                    window.vizCollapsedNodes.add(targetNodeId);
                    overlayBtn.innerText = 'Open';
                    getVisibleDescendants(targetNodeId);
                    animate(1, 0, (progress) => {
                        const posUpdates = descendantsToAnimate.map(id => {
                            const ideal = window.vizIdealPositions[id] || {x: 0, y: 0};
                            return { id, x: parentPos.x + (ideal.x - parentPos.x) * progress, y: parentPos.y + (ideal.y - parentPos.y) * progress };
                        });
                        network.body.data.nodes.update(posUpdates);
                    }, () => {
                        network.body.data.nodes.update(descendantsToAnimate.map(id => ({ id, hidden: true })));
                        network.body.data.edges.update(edgesToToggle.map(id => ({ id, hidden: true })));
                    });
                }
            };

            // --- RIGHT CLICK MENU HOOK ---
            network.on("oncontext", function (params) {
                params.event.preventDefault();
                const nodeId = network.getNodeAt(params.pointer.DOM);
                if (nodeId) {
                    const n = allNodes.find(x => x.id === nodeId);
                    if (!n) return;
                    
                    const menuOpts = [];
                    
                    // 1. Native Canvas HTML Overlay Rename
                    menuOpts.push({
                        label: '✏️ Rename Node',
                        action: () => {
                            const pos = network.getPositions([nodeId])[nodeId];
                            const domPos = network.canvasToDOM(pos);
                            const input = document.createElement('input');
                            input.className = 'viz-rename-input';
                            input.value = n.title;
                            input.style.left = domPos.x + 'px';
                            input.style.top = domPos.y + 'px';
                            container.appendChild(input);
                            input.focus(); input.select();
                            const finishRename = async () => {
                                const newName = input.value.trim();
                                if (newName && newName !== n.title) {
                                    const encTitle = await encryptText(newName);
                                    socket.emit('update_plan_node', { id: nodeId, title: encTitle });
                                }
                                input.remove();
                            };
                            input.onblur = finishRename;
                            input.onkeydown = (e) => { if(e.key === 'Enter') input.blur(); if(e.key === 'Escape') input.remove(); };
                        }
                    });
                    
                    // 2. Nested Status Menu
                    menuOpts.push({
                        label: '🔄 Set Status',
                        subItems: [
                            { label: 'To Do', action: () => socket.emit('update_plan_node', { id: nodeId, status: 'todo' }) },
                            { label: 'Working On', action: () => socket.emit('update_plan_node', { id: nodeId, status: 'in_progress' }) },
                            { label: 'Done', action: () => socket.emit('update_plan_node', { id: nodeId, status: 'done' }) }
                        ]
                    });
                    
                    if (n.attachments && n.attachments.length > 0) {
                        const att = n.attachments[n.attachments.length - 1];
                        const proxyUrl = `${BASE}/proxy_file?url=${encodeURIComponent(att.url)}&name=${encodeURIComponent(att.name || 'file')}&public_id=${encodeURIComponent(att.public_id || '')}&res_type=${encodeURIComponent(att.resource_type || '')}&action=inline`;

                        let previewHtml = '';
                        if (att.type === 'image') {
                            previewHtml = `<div style="text-align:center; padding: 5px;"><img src="${proxyUrl}" style="max-width:160px; max-height:120px; border-radius:6px; border: 1px solid var(--border); object-fit: contain;"></div>`;
                        } else {
                            previewHtml = `<div style="text-align:center; font-weight:600; padding: 10px; max-width: 200px; white-space: normal;">📄 ${att.name || 'PDF Document'}</div>`;
                        }
                        
                        // 3. Nested File Preview Menu
                        menuOpts.push({
                            label: '📎 Show File',
                            subItems: [{
                                label: previewHtml + `<div style="text-align:center; font-size: 0.8rem; color: var(--primary); margin-top: 5px;">Click to ${att.type === 'image' ? 'Open' : 'Download'}</div>`,
                                action: () => window.open(proxyUrl, '_blank')
                            }]
                        });
                    }

                    if (getNodeDepth(nodeId) < 4) {
                        menuOpts.push({
                            label: '➕ Add Sub-Step',
                            action: async () => {
                                const encTitle = await encryptText("New Sub-Step");
                                socket.emit('add_plan_node', { plan_id: currentPlanId, parent_id: nodeId, title: encTitle });
                            }
                        });
                    }

                    menuOpts.push({
                        label: '🗑️ Delete Step',
                        class: 'danger',
                        action: () => {
                            if (confirm("Delete this step from project?")) {
                                socket.emit('delete_plan_node', { plan_id: currentPlanId, node_id: nodeId });
                            }
                        }
                    });

                    showContextMenu(params.event.pageX, params.event.pageY, menuOpts);
                } else {
                    // Clicked empty canvas space
                    showContextMenu(params.event.pageX, params.event.pageY, [
                        { label: '➕ Add Root Step', action: async () => {
                            const encTitle = await encryptText("New Step");
                            socket.emit('add_plan_node', { plan_id: currentPlanId, parent_id: null, title: encTitle });
                        }},
                        { label: '🎯 Center Camera', action: () => network.fit({ animation: true }) },
                        { label: '❌ Close Visualization', action: () => document.getElementById('close-viz-btn').click() }
                    ]);
                }
            });
        }, 50);
    }

    // Dynamically inject the Vis-Network library only when the user requests a visualization!
    if (typeof vis === 'undefined') {
        const script = document.createElement('script');
        script.src = "https://cdnjs.cloudflare.com/ajax/libs/vis-network/9.1.9/standalone/umd/vis-network.min.js";
        script.onload = renderNetwork;
        document.head.appendChild(script);
    } else {
        renderNetwork();
    }
}

document.getElementById('close-viz-btn').onclick = () => {
    document.getElementById('viz-modal').style.display = 'none';
    document.getElementById('viz-network-container').innerHTML = ''; // Clear memory
    window.vizNetwork = null;
};