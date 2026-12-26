import os
import cloudinary
import cloudinary.uploader
import cloudinary.utils
from flask import Flask, render_template, request, jsonify, session, redirect, url_for, Response, stream_with_context
from flask_socketio import SocketIO, send, emit, join_room
from pymongo import MongoClient
from bson import ObjectId
from dotenv import load_dotenv
from functools import wraps
from datetime import datetime, timedelta  # <-- Add timedelta here  
import urllib.request
import urllib.error
from urllib.parse import quote, unquote
import re
from datetime import datetime, timedelta
import encrypter as enc 
import firebase_admin
from firebase_admin import credentials, auth as firebase_auth
from pathlib import Path
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address

load_dotenv()

try:
    p = None
    paths = [
        '/etc/secrets/firebase-service-account.json',  # Render absolute path
        'etc/secrets/firebase-service-account.json', 
        'etc\\secrets\\firebase-service-account.json', 
        'firebase-service-account.json'
    ]
    for i in paths:
        x = Path(i)
        if x.is_file():
            p = i
            break
            
    if p:
        cred = credentials.Certificate(p)
        firebase_admin.initialize_app(cred)
    else:
        print("Firebase Admin Error: Service account JSON file not found in expected paths.")
except Exception as e:
    print(f"Firebase Admin Initialization Error: {e}")

app = Flask(__name__)

app.config['TEMPLATES_AUTO_RELOAD'] = True
app.config['MAX_CONTENT_LENGTH'] = 16 * 1024 * 1024 # 16 MB max upload

limiter = Limiter(
    get_remote_address,
    app=app,
    default_limits=["1000 per day", "300 per hour"],
    storage_uri="memory://"
)

@app.errorhandler(413)
def request_entity_too_large(error):
    if request.path.startswith('/api/') or request.path == '/upload':
        return jsonify({'error': 'File is too large (max 16MB)'}), 413
    return "File is too large (max 16MB)", 413

@app.after_request
def add_security_headers(response):
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['X-Frame-Options'] = 'SAMEORIGIN'
    response.headers['X-XSS-Protection'] = '1; mode=block'
    return response



# 1. Random key on boot guarantees everyone is logged out when the server restarts
app.config['SECRET_KEY'] = os.urandom(32) 

# 2. Enforce a strict 10-minute expiration on the server side
app.config['PERMANENT_SESSION_LIFETIME'] = timedelta(minutes=10)

# Dynamically select async_mode: 'threading' for local Windows testing, 
# 'gevent' for production (Linux). This fixes the gevent-websocket RuntimeError.
selected_async_mode = 'threading' if os.name == 'nt' else 'gevent'
socketio = SocketIO(app, cors_allowed_origins="*", async_mode=selected_async_mode)

cloudinary.config(
    cloud_name = os.getenv('CLOUDINARY_CLOUD_NAME'),
    api_key = os.getenv('CLOUDINARY_API_KEY'),
    api_secret = os.getenv('CLOUDINARY_API_SECRET')
)

client = MongoClient(os.getenv('MONGO_URI'))
db = client['tsync_database']

# --- DATABASE COLLECTIONS ---
chats_collection = db['chats']
messages_collection = db['messages']
users_collection = db['users']
diary_collection = db['diary']
todo_lists_collection = db['todo_lists']
todos_collection = db['todos']
reminders_collection = db['reminders']
friend_requests_collection = db['friend_requests']
reminder_lists_collection = db['reminder_lists']
plans_collection = db['plans']
plan_nodes_collection = db['plan_nodes']


def login_required(f):
    @wraps(f)
    def decorated_function(*args, **kwargs):
        if 'user_id' not in session: return redirect(url_for('login'))
        return f(*args, **kwargs)
    return decorated_function

@app.context_processor
def inject_firebase_config():
    return {
        'firebase_config': {
            'apiKey': os.getenv('FIREBASE_API_KEY', ''),
            'authDomain': os.getenv('FIREBASE_AUTH_DOMAIN', ''),
            'projectId': os.getenv('FIREBASE_PROJECT_ID', ''),
            'storageBucket': os.getenv('FIREBASE_STORAGE_BUCKET', ''),
            'messagingSenderId': os.getenv('FIREBASE_MESSAGING_SENDER_ID', ''),
            'appId': os.getenv('FIREBASE_APP_ID', ''),
            'measurementId': os.getenv('FIREBASE_MEASUREMENT_ID', '')
        }
    }

@app.route('/register', methods=['GET', 'POST'])
@limiter.limit("5 per minute")
def register():
    if request.method == 'POST':
        username = request.form.get('username')
        display_name = request.form.get('display_name')
        password = request.form.get('password')
        encrypted_sync_key = request.form.get('encrypted_sync_key')

        if not re.match(r'^[^\s@]+@[^\s@]+\.[^\s@]+$', username):
            return render_template('register.html', error="Username must be a valid email address.")
            
        if not display_name or len(display_name) > 16 or not re.match(r'^[a-z0-9_]+$', display_name):
            return render_template('register.html', error="Display name must be max 16 chars, lowercase a-z, 0-9, and _ only.")

        if users_collection.find_one({'username': username}):
            return render_template('register.html', error="Username already exists")
        
        if users_collection.find_one({'display_name': display_name}):
            return render_template('register.html', error="Display name already exists")

        user_id = users_collection.insert_one({
            'username': username,
            'display_name': display_name,
            'password': enc.encrypt(password), 
            'encrypted_sync_key': encrypted_sync_key
        }).inserted_id
        
        session.permanent = True
        session['user_id'] = str(user_id)
        session['username'] = username
        session['display_name'] = display_name
        
        return redirect(url_for('index'))
    return render_template('register.html')

@app.route('/login', methods=['GET', 'POST'])
@limiter.limit("10 per minute")
def login():
    # NEW: Handle silent AJAX login requests from our Javascript interceptor
    if request.is_json:
        data = request.get_json()
        username = data.get('username')
        password = data.get('password')
        
        username_query = username.strip().lower()
        user = users_collection.find_one({
            '$or': [
                {'username': username}, 
                {'display_name': username_query}
            ]
        })
        
        if user and enc.decrypt(user['password']) == password:
            session.permanent = True  
            session['user_id'] = str(user['_id'])
            session['username'] = user['username']
            session['display_name'] = user.get('display_name', '')
            
            # Send the locked key back to the browser so the user's password can unlock it
            return jsonify({
                'success': True, 
                'encrypted_sync_key': user.get('encrypted_sync_key', ''),
                'display_name': user.get('display_name', '')
            })
            
        return jsonify({'success': False, 'error': 'Invalid username or password'})

    # If it's a normal GET request, just show the login page
    return render_template('login.html')

@app.route('/google_login', methods=['POST'])
def google_login():
    if request.is_json:
        data = request.get_json()
        id_token = data.get('idToken')
        
        if not id_token:
            return jsonify({'success': False, 'error': 'No authentication token provided.'})
            
        try:
            # Securely verify the token using Firebase Admin
            decoded_token = firebase_auth.verify_id_token(id_token)
            email = decoded_token.get('email')
        except Exception as e:
            return jsonify({'success': False, 'error': f'Invalid or expired Google token: {str(e)}'})
        
        user = users_collection.find_one({'username': email})
        
        if user:
            session.permanent = True  
            session['user_id'] = str(user['_id'])
            session['username'] = user['username']
            session['display_name'] = user.get('display_name', '')
            
            # Decrypt password server-side to let the client unlock the Sync Key silently
            return jsonify({
                'success': True, 
                'encrypted_sync_key': user.get('encrypted_sync_key', ''),
                'password': enc.decrypt(user['password']),
                'display_name': user.get('display_name', '')
            })
            
        return jsonify({'success': False, 'error': 'Google account not found. Please register first.'})
    return jsonify({'success': False, 'error': 'Invalid request'})

@app.route('/set_display_name', methods=['POST'])
@login_required
def set_display_name():
    if request.is_json:
        data = request.get_json()
        display_name = data.get('display_name')
        
        if not display_name or len(display_name) > 16 or not re.match(r'^[a-z0-9_]+$', display_name):
            return jsonify({'success': False, 'error': 'Must be max 16 chars, lowercase a-z, 0-9, _'})
            
        if users_collection.find_one({'display_name': display_name}):
            return jsonify({'success': False, 'error': 'Display name already taken'})
            
        users_collection.update_one({'_id': ObjectId(session['user_id'])}, {'$set': {'display_name': display_name}})
        session['display_name'] = display_name
        return jsonify({'success': True})
    return jsonify({'success': False, 'error': 'Invalid request'})

@app.route('/check_display_name', methods=['POST'])
def check_display_name():
    # Basic API logic for availability
    data = request.get_json()
    display_name = data.get('display_name', '')
    
    if not display_name or len(display_name) > 16 or not re.match(r'^[a-z0-9_]+$', display_name):
        return jsonify({'available': False, 'error': 'Invalid format'})
        
    existing = users_collection.find_one({'display_name': display_name})
    if existing:
        suggestions = []
        for i in range(1, 5):
            suggestion = f"{display_name}{i}"
            if not users_collection.find_one({'display_name': suggestion}):
                suggestions.append(suggestion)
                if len(suggestions) == 3: break
        return jsonify({'available': False, 'error': 'Not available', 'suggestions': suggestions})
        
    return jsonify({'available': True})

@app.route('/logout')
def logout():
    session.clear()
    return redirect(url_for('login'))

# --- APP ROUTES ---
@app.route('/')
def index():
    if 'user_id' in session:
        return render_template('home.html')
    return render_template('landing.html')




@app.route('/chat')
@login_required
def chat():
    current_user_id = session['user_id']
    pending_count = friend_requests_collection.count_documents({
        'receiver_id': current_user_id,
        'status': 'pending'
    })
    return render_template('chat.html', pending_count=pending_count)

@app.route('/todo')
@login_required
def todo(): return render_template('todo.html') 

@app.route('/diary')
@login_required
def diary(): return render_template('diary.html') # NEW: Route added

@app.route('/reminders')
@login_required
def reminders(): 
    return render_template('reminders.html')

@app.route('/planner')
@login_required
def planner(): return render_template('planner.html')

@app.route('/upload', methods=['POST'])
@login_required
@limiter.limit("20 per minute")
def upload_file():
    if 'file' not in request.files: return jsonify({'error': 'No file part'}), 400
    file = request.files['file']
    file_type = request.form.get('file_type', 'other')
    try:
        folder_name = f"tsync_uploads/{os.urandom(4).hex()}"
        
        # Force 'raw' resource type to permanently bypass Cloudinary's 401 PDF security blocks!
        res_type = 'image' if file_type == 'image' else 'video' if file_type == 'video' else 'raw'
        
        upload_options = {
            "resource_type": res_type, 
            "folder": folder_name
        }
        if file_type == 'image': upload_options["transformation"] = [{"width": 1280, "crop": "limit"}, {"quality": "auto:good"}]
        upload_result = cloudinary.uploader.upload(file, **upload_options)
        return jsonify({'url': upload_result['secure_url'], 'name': file.filename, 'type': file_type, 'public_id': upload_result['public_id'], 'resource_type': upload_result['resource_type'], 'size': upload_result['bytes']})
    except Exception as e: return jsonify({'error': str(e)}), 500

@app.route('/proxy_file')
@login_required
def proxy_file():
    file_url = request.args.get('url')
    file_name = request.args.get('name')
    public_id = request.args.get('public_id')
    res_type = request.args.get('res_type')
    action = request.args.get('action', 'download') # 'download' or 'inline'
    
    if not file_url or not file_name:
        return "Missing parameters", 400
        
    try:
        # Fallbacks for older cached frontend messages
        if not res_type:
            if '/raw/upload/' in file_url: res_type = 'raw'
            elif '/video/upload/' in file_url: res_type = 'video'
            else: res_type = 'image'
            
        response = None
        
        # 1. Try to stream the plain URL first. Works instantly for all new files and public images!
        req = urllib.request.Request(file_url, headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'})
        try:
            response = urllib.request.urlopen(req)
        except urllib.error.HTTPError as he:
            if he.code in [401, 403, 404]:
                # 2. Legacy PDF blocked by Cloudinary. Brute-force encoding variations to mathematically guarantee a match!
                variations = []
                if public_id: variations.extend([public_id, unquote(public_id), unquote(unquote(public_id))])
                
                try:
                    path = file_url.split('/upload/')[1]
                    if path.startswith('v') and '/' in path: path = path.split('/', 1)[1] 
                    if res_type != 'raw' and '.' in path: ext_pub = path.rsplit('.', 1)[0]
                    else: ext_pub = path 
                    variations.extend([ext_pub, unquote(ext_pub), unquote(unquote(ext_pub))])
                except Exception: pass

                last_error = he
                for pid in set(variations):
                    if not pid: continue
                    options = {"resource_type": res_type, "type": "upload", "sign_url": True, "secure": True}
                    if res_type != 'raw' and '.' in file_url: options['format'] = file_url.rsplit('.', 1)[-1]
                    if '/upload/v' in file_url:
                        v_part = file_url.split('/upload/v')[1].split('/')[0]
                        if v_part.isdigit(): options['version'] = v_part
                            
                    s_url, _ = cloudinary.utils.cloudinary_url(pid, **options)
                    s_req = urllib.request.Request(s_url, headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'})
                    try:
                        response = urllib.request.urlopen(s_req)
                        break # Successfully bypassed the block!
                    except urllib.error.HTTPError as she:
                        last_error = she
                        continue
                
                if not response: raise last_error
            else:
                raise he
        
        safe_name = quote(file_name)
        disposition = 'attachment' if action == 'download' else 'inline'
        content_type = response.info().get_content_type()
        
        # Force PDF content type so the browser viewer always works
        if file_name.lower().endswith('.pdf'):
            content_type = 'application/pdf'
            
        headers = {
            'Content-Disposition': f"{disposition}; filename*=UTF-8''{safe_name}",
            'Content-Type': content_type
        }
        
        def generate():
            while True:
                chunk = response.read(8192)
                if not chunk: break
                yield chunk

        return Response(stream_with_context(generate()), headers=headers)
    except Exception as e:
        print(f"Proxy Stream Error: {str(e)}")
        return f"Error loading file: {str(e)}", 500

@app.route('/keep-alive')
def keep_alive():
    return "I am awake!", 200

@app.route('/heartbeat', methods=['GET'])
@login_required
def heartbeat():
    session.modified = True
    return jsonify({'success': True, 'message': 'Session extended'})

# --- SETTINGS & PROFILE ROUTES ---
@app.route('/settings')
@login_required
def settings():
    # Pass any success/error messages from redirect
    success = request.args.get('success')
    error = request.args.get('error')
    return render_template('settings.html', success=success, error=error)

@app.route('/update_password', methods=['POST'])
@login_required
def update_password():
    new_password = request.form.get('new_password')
    new_encrypted_sync_key = request.form.get('new_encrypted_sync_key')

    if new_password and new_encrypted_sync_key:
        user = users_collection.find_one({'_id': ObjectId(session['user_id'])})
        
        password_changes = user.get('password_changes', [])
        now = datetime.utcnow()
        recent_changes = [t for t in password_changes if now < t + timedelta(days=1)]
        if len(recent_changes) >= 3:
            return redirect(url_for('settings', error="You can only change your password 3 times every 24 hours."))
        
        recent_changes.append(now)

        users_collection.update_one(
            {'_id': ObjectId(session['user_id'])}, 
            {'$set': {
                'password': enc.encrypt(new_password),
                'encrypted_sync_key': new_encrypted_sync_key,
                'password_changes': recent_changes
            }}
        )
        socketio.emit('force_logout', {}, room=session['user_id'])
        return redirect(url_for('settings', success="Account password and Sync Key updated successfully!"))
    return redirect(url_for('settings', error="Invalid request."))

@app.route('/update_display_name', methods=['POST'])
@login_required
def update_display_name():
    new_display_name = request.form.get('new_display_name', '').strip().lower()
    
    if not new_display_name or len(new_display_name) > 16 or not re.match(r'^[a-z0-9_]+$', new_display_name):
        return redirect(url_for('settings', error="Display name must be max 16 chars, lowercase a-z, 0-9, and _ only."))

    user = users_collection.find_one({'_id': ObjectId(session['user_id'])})
    last_change = user.get('last_display_name_change')
    if last_change and datetime.utcnow() < last_change + timedelta(days=1):
        return redirect(url_for('settings', error="You can only change your display name once every 24 hours."))

    if users_collection.find_one({'display_name': new_display_name}):
        return redirect(url_for('settings', error="Display name is already taken."))

    users_collection.update_one(
        {'_id': ObjectId(session['user_id'])}, 
        {'$set': {
            'display_name': new_display_name,
            'last_display_name_change': datetime.utcnow()
        }}
    )
    session['display_name'] = new_display_name
    return redirect(url_for('settings', success="Display Name updated successfully!"))

@app.route('/save_sync_key', methods=['POST'])
@login_required
def save_sync_key():
    if request.is_json:
        data = request.get_json()
        key = data.get('encrypted_sync_key')
        if key:
            users_collection.update_one(
                {'_id': ObjectId(session['user_id'])}, 
                {'$set': {'encrypted_sync_key': key}}
            )
            return jsonify({'success': True})
    return jsonify({'success': False})

# --- GLOBAL CHAT & FRIEND REQUESTS ---

@app.route('/global_chat')
@login_required
def global_chat():
    return redirect(url_for('chat'))

@app.route('/friend_requests')
@login_required
def friend_requests():
    current_user_id = session['user_id']
    
    # Get all requests involving current user
    requests_cursor = friend_requests_collection.find({
        '$or': [
            {'sender_id': current_user_id},
            {'receiver_id': current_user_id}
        ]
    }).sort('created_at', -1)
    
    formatted_requests = []
    for req in requests_cursor:
        is_outgoing = (req['sender_id'] == current_user_id)
        other_user_id = req['receiver_id'] if is_outgoing else req['sender_id']
        other_user = users_collection.find_one({'_id': ObjectId(other_user_id)})
        
        if other_user and other_user.get('display_name'):
            formatted_requests.append({
                'id': str(req['_id']),
                'display_name': other_user['display_name'],
                'is_outgoing': is_outgoing,
                'status': req.get('status', 'pending')
            })
            
    return render_template('friend_requests.html', requests=formatted_requests)

@app.route('/api/search_users', methods=['POST'])
@login_required
def search_users():
    if not request.is_json: return jsonify({'users': []})
    query = request.get_json().get('query', '').strip().lower()
    if not query: return jsonify({'users': []})
    
    current_user_id = session['user_id']
    
    # Search users by display name matching regex
    matched_users = users_collection.find({
        'display_name': {'$regex': f'^{query}', '$options': 'i'},
        '_id': {'$ne': ObjectId(current_user_id)}
    }).limit(20)
    
    result = []
    for u in matched_users:
        if not u.get('display_name'): continue # Skip those without display name
        
        # Check friend status
        friendship = friend_requests_collection.find_one({
            '$or': [
                {'sender_id': current_user_id, 'receiver_id': str(u['_id'])},
                {'sender_id': str(u['_id']), 'receiver_id': current_user_id}
            ]
        })
        
        status = 'none'
        if friendship:
            status = friendship.get('status', 'pending')
            if status == 'denied':
                status = 'none' # Either party can request again
            elif status == 'blocked':
                if friendship.get('receiver_id') == current_user_id:
                    status = 'none' # I blocked them, I can request again (unblocks)
                else:
                    status = 'Blocked' # They blocked me
            
        result.append({
            'id': str(u['_id']),
            'display_name': u['display_name'],
            'status': status
        })
        
    return jsonify({'users': result})

@app.route('/api/send_friend_request', methods=['POST'])
@login_required
def send_friend_request():
    if not request.is_json: return jsonify({'error': 'Invalid request'})
    receiver_id = request.get_json().get('receiver_id')
    current_user_id = session['user_id']
    
    if not receiver_id or receiver_id == current_user_id:
        return jsonify({'error': 'Invalid user'})
        
    existing = friend_requests_collection.find_one({
        '$or': [
            {'sender_id': current_user_id, 'receiver_id': receiver_id},
            {'sender_id': receiver_id, 'receiver_id': current_user_id}
        ]
    })
    
    if existing:
        status = existing.get('status')
        if status in ['pending', 'accepted']:
            return jsonify({'error': 'Request already exists'})
        if status == 'blocked' and existing.get('receiver_id') == receiver_id:
            return jsonify({'error': 'You cannot send a request to this user.'})
            
        # Overwrite the existing document with the new request
        friend_requests_collection.update_one(
            {'_id': existing['_id']},
            {'$set': {
                'sender_id': current_user_id,
                'receiver_id': receiver_id,
                'status': 'pending',
                'updated_at': datetime.utcnow()
            }}
        )
        return jsonify({'success': True})
        
    friend_requests_collection.insert_one({
        'sender_id': current_user_id,
        'receiver_id': receiver_id,
        'status': 'pending',
        'created_at': datetime.utcnow()
    })
    
    return jsonify({'success': True})

@app.route('/api/get_friends', methods=['GET'])
@login_required
def get_friends():
    current_user_id = session['user_id']
    friends = []
    # Find all accepted requests involving the current user
    for req in friend_requests_collection.find({
        '$or': [{'sender_id': current_user_id}, {'receiver_id': current_user_id}],
        'status': 'accepted'
    }):
        friend_id = req['receiver_id'] if req['sender_id'] == current_user_id else req['sender_id']
        u = users_collection.find_one({'_id': ObjectId(friend_id)})
        if u:
            friends.append({'id': str(u['_id']), 'display_name': u.get('display_name', '')})
    return jsonify({'friends': friends})

@app.route('/api/respond_friend_request', methods=['POST'])
@login_required
def respond_friend_request():
    if not request.is_json: return jsonify({'error': 'Invalid request'})
    data = request.get_json()
    req_id = data.get('request_id')
    action = data.get('action') # 'accepted' or 'denied'
    current_user_id = session['user_id']
    
    if not req_id or action not in ['accepted', 'denied', 'blocked']:
        return jsonify({'error': 'Invalid parameters'})
        
    req = friend_requests_collection.find_one({'_id': ObjectId(req_id)})
    if not req or req['receiver_id'] != current_user_id:
        return jsonify({'error': 'Unauthorized'})
        
    friend_requests_collection.update_one(
        {'_id': ObjectId(req_id)},
        {'$set': {'status': action, 'updated_at': datetime.utcnow()}}
    )
    
    if action == 'accepted':
        # Auto-create DM
        existing_chat = chats_collection.find_one({
            'type': 'direct',
            'participants': {'$all': [req['sender_id'], req['receiver_id']]}
        })
        if not existing_chat:
            chats_collection.insert_one({
                'type': 'direct',
                'participants': [req['sender_id'], req['receiver_id']],
                'created_at': datetime.utcnow()
            })
            
    return jsonify({'success': True})

# --- WEBSOCKETS (CORE SETUP) ---
@socketio.on('connect')
def handle_connect():
    if 'user_id' not in session: return False 
    user_id = session['user_id']
    join_room(user_id) 
    
    # Load all chats (personal + direct)
    all_chats = list(chats_collection.find({
        '$or': [
            {'user_id': user_id},
            {'participants': user_id}
        ]
    }))
    
    formatted_chats = []
    for c in all_chats:
        chat_id = str(c['_id'])
        join_room(chat_id) # Join room so DMs route properly
        
        if c.get('type') == 'direct':
            other_id = c['participants'][0] if c['participants'][1] == user_id else c['participants'][1]
            other_user = users_collection.find_one({'_id': ObjectId(other_id)})
            name = '@' + other_user['display_name'] if (other_user and other_user.get('display_name')) else "Unknown User"
            formatted_chats.append({'id': chat_id, 'name': name, 'is_direct': True, 'type': 'direct'})
        else:
            formatted_chats.append({'id': chat_id, 'name': c.get('name', 'New Chat'), 'is_direct': False, 'type': c.get('type', 'personal')})
            
    emit('load_sidebar', formatted_chats)
    
    todo_lists = [{'id': str(t['_id']), 'name': t.get('name', 'New List')} for t in todo_lists_collection.find({'user_id': user_id})]
    emit('load_todo_sidebar', todo_lists)

# --- DIARY SOCKETS (CLOUD SAFE) ---
@socketio.on('request_diary_entry')
def request_diary_entry(date_str):
    user_id = session.get('user_id')
    if not user_id: return
    
    entry = diary_collection.find_one({'user_id': user_id, 'date': date_str})
    if entry:
        # Pull text directly from MongoDB, no file needed!
        content = entry.get('content', '')
        emit('load_diary_entry', {
            'date': date_str,
            'content': content,
            'enc_code': entry['enc_code'],
            'created_at': entry['created_at'],
            'updated_at': entry['updated_at']
        }, to=user_id)
    else:
        # Entry doesn't exist yet for this date
        emit('load_diary_entry', {'date': date_str, 'content': None}, to=user_id)

@socketio.on('save_diary_entry')
def save_diary_entry(data):
    user_id = session.get('user_id')
    if not user_id: return
    
    date_str = data['date']
    content = data['content']     
    enc_code = data['enc_code']   
    
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    entry = diary_collection.find_one({'user_id': user_id, 'date': date_str})
    
    if not entry:
        diary_collection.insert_one({
            'user_id': user_id,
            'date': date_str,
            'content': content,  # Save the encrypted text directly to the database
            'enc_code': enc_code,
            'created_at': now_str,
            'updated_at': now_str
        })
    else:
        diary_collection.update_one({'_id': entry['_id']}, {
            '$set': { 'content': content, 'enc_code': enc_code, 'updated_at': now_str }
        })
        
    emit('diary_entry_saved', {
        'date': date_str, 'content': content, 'enc_code': enc_code, 'updated_at': now_str
    }, to=user_id)


# (KEEP ALL YOUR EXISTING CHAT AND TODO SOCKET EVENTS EXACTLY AS THEY WERE HERE)
def check_chat_owner(chat_id, user_id): 
    return chats_collection.find_one({'_id': ObjectId(chat_id), '$or': [{'user_id': user_id}, {'participants': user_id}]}) is not None
def destroy_cloudinary_file(msg):
    public_id = msg.get('public_id')
    res_type = msg.get('cloudinary_resource_type', 'image')
    if not public_id and 'file_url' in msg:
        try:
            path = msg['file_url'].split('/upload/')[1]
            if path.startswith('v') and '/' in path: path = path.split('/', 1)[1] 
            if res_type != 'raw' and '.' in path: public_id = path.rsplit('.', 1)[0]
            else: public_id = path 
        except Exception: pass
    if public_id:
        try: cloudinary.uploader.destroy(public_id, resource_type=res_type, invalidate=True)
        except Exception as e: print(f"Cloudinary Error: {e}")

@socketio.on('create_chat')
def create_chat():
    user_id = session.get('user_id')
    if not user_id: return
    chat_id = str(chats_collection.insert_one({'name': 'New Chat', 'user_id': user_id}).inserted_id)
    emit('chat_created', {'id': chat_id, 'name': 'New Chat'}, to=user_id)

@socketio.on('join_chat_room')
def on_join_chat_room(data):
    chat_id = data.get('chat_id')
    user_id = session.get('user_id')
    if chat_id and user_id and check_chat_owner(chat_id, user_id):
        join_room(chat_id)

@socketio.on('create_group_chat')
def create_group_chat(data):
    user_id = session.get('user_id')
    if not user_id: return
    
    name = data.get('name', 'New Group')
    participant_ids = data.get('participants', [])
    if len(participant_ids) < 2: return
    
    participants = [user_id] + participant_ids
    
    chat_doc = {
        'type': 'group',
        'name': name,
        'participants': participants,
        'created_at': datetime.utcnow(),
        'admins': [user_id]
    }
    chat_id = str(chats_collection.insert_one(chat_doc).inserted_id)
    
    for p_id in participants:
        emit('chat_created', {
            'id': chat_id,
            'name': name,
            'is_direct': False,
            'type': 'group',
            'auto_select': p_id == user_id
        }, to=p_id)

@socketio.on('leave_group')
def leave_group(chat_id):
    user_id = session.get('user_id')
    if not user_id: return
    chat = chats_collection.find_one({'_id': ObjectId(chat_id), 'type': 'group'})
    if not chat: return
    
    chats_collection.update_one(
        {'_id': ObjectId(chat_id)},
        {'$pull': {'participants': user_id, 'admins': user_id}}
    )
    # Inform the user so the chat disappears from their sidebar
    emit('chat_deleted', chat_id, to=user_id)
    # Could also emit a system message to the group here in the future


@socketio.on('request_chat_history')
def load_chat_history(chat_id):
    user_id = session.get('user_id')
    if not user_id or not check_chat_owner(chat_id, user_id): return
    users_cache = {}
    chat = chats_collection.find_one({'_id': ObjectId(chat_id)})
    if chat and 'participants' in chat:
        for p_id in chat['participants']:
            u = users_collection.find_one({'_id': ObjectId(p_id)})
            if u: users_cache[p_id] = u.get('display_name', '')
            
    history = []
    for msg in messages_collection.find({'chat_id': chat_id}).sort('timestamp', 1):
        if user_id in msg.get('hidden_from', []):
            continue
        msg_obj = {'id': str(msg['_id']), 'sender_id': msg.get('user_id')}
        if msg.get('user_id') in users_cache:
            msg_obj['sender_name'] = users_cache[msg.get('user_id')]
        if 'text' in msg: msg_obj['text'] = msg['text']
        if 'reply_to' in msg: msg_obj['reply_to'] = msg['reply_to']

        if 'file_url' in msg:
            msg_obj.update({'file_url': msg['file_url'], 'file_name': msg['file_name'], 'file_type': msg['file_type'], 'file_size': msg.get('file_size')})
            res_type = msg.get('cloudinary_resource_type')
            if not res_type: res_type = 'raw' if msg.get('file_type') == 'other' else 'image'
            msg_obj['cloudinary_resource_type'] = res_type
            
            pub_id = msg.get('public_id')
            if not pub_id:
                try:
                    path = msg['file_url'].split('/upload/')[1]
                    if path.startswith('v') and '/' in path: path = path.split('/', 1)[1] 
                    if res_type != 'raw' and '.' in path: pub_id = path.rsplit('.', 1)[0]
                    else: pub_id = path 
                except Exception: pub_id = ""
            msg_obj['public_id'] = pub_id
            
        history.append(msg_obj)
    emit('load_history', {'chat_id': chat_id, 'history': history})

@socketio.on('send_message')
def handle_send_message(data):
    if 'user_id' not in session: return
    chat_id = data['chat_id']
    chat = chats_collection.find_one({'_id': ObjectId(chat_id)})
    if not chat: return
    
    if chat.get('user_id') != session['user_id'] and session['user_id'] not in chat.get('participants', []):
        return # Unauthorized
        
    msg = {
        'chat_id': chat_id,
        'user_id': session['user_id'],
        'text': data.get('text', ''),
        'timestamp': datetime.utcnow()
    }
    if 'reply_to' in data:
        msg['reply_to'] = data['reply_to']
    
    if 'file_url' in data:
        msg.update({
            'file_url': data['file_url'],
            'file_name': data.get('file_name', ''),
            'file_type': data.get('file_type', 'other'),
            'public_id': data.get('public_id', ''),
            'cloudinary_resource_type': data.get('cloudinary_resource_type', ''),
            'file_size': data.get('file_size', 0)
        })
        
    msg_id = messages_collection.insert_one(msg).inserted_id
    
    response_msg = {
        'id': str(msg_id),
        'chat_id': chat_id,
        'sender_id': session['user_id'],
        'sender_name': session.get('display_name', ''),
        'text': msg.get('text', ''),
        'file_url': msg.get('file_url'),
        'file_name': msg.get('file_name'),
        'file_type': msg.get('file_type'),
        'public_id': msg.get('public_id'),
        'cloudinary_resource_type': msg.get('cloudinary_resource_type'),
        'file_size': msg.get('file_size')
    }
    if 'reply_to' in msg:
        response_msg['reply_to'] = msg['reply_to']
    
    # Emit to the chat's specific room so both participants get it!
    emit('receive_message', response_msg, room=chat_id)

@socketio.on('edit_message')
def edit_message(data):
    user_id = session.get('user_id')
    chat_id = data.get('chat_id')
    msg_id = data.get('msg_id')
    new_text = data.get('new_text', '').strip()
    
    if not user_id or not check_chat_owner(chat_id, user_id) or not msg_id or not new_text: return
    
    msg = messages_collection.find_one({'_id': ObjectId(msg_id), 'chat_id': chat_id})
    if not msg: return
    
    if msg.get('user_id') != user_id:
        return
        
    messages_collection.update_one({'_id': ObjectId(msg_id)}, {'$set': {'text': new_text, 'edited': True}})
    
    emit('message_edited', {
        'chat_id': chat_id,
        'msg_id': msg_id,
        'new_text': new_text
    }, room=chat_id)

@socketio.on('delete_messages')
def delete_messages(data):
    user_id = session.get('user_id')
    chat_id = data['chat_id']
    if not user_id or not check_chat_owner(chat_id, user_id): return
    msg_ids = data['msg_ids']
    object_ids = [ObjectId(mid) for mid in msg_ids]
    
    chat = chats_collection.find_one({'_id': ObjectId(chat_id)})
    if not chat: return
    is_direct = (chat.get('type') == 'direct')
    is_group = (chat.get('type') == 'group')
    is_personal = not is_direct and not is_group
    is_admin = user_id in chat.get('admins', [])
    
    permanent_deletes = []
    hidden_deletes = []
    
    for msg in messages_collection.find({'_id': {'$in': object_ids}, 'chat_id': chat_id}):
        if is_personal or msg.get('user_id') == user_id or (is_group and is_admin):
            permanent_deletes.append(str(msg['_id']))
            destroy_cloudinary_file(msg)
        else:
            hidden_deletes.append(str(msg['_id']))
            
    if permanent_deletes:
        perm_obj_ids = [ObjectId(mid) for mid in permanent_deletes]
        messages_collection.delete_many({'_id': {'$in': perm_obj_ids}})
        emit('messages_deleted', {'chat_id': chat_id, 'msg_ids': permanent_deletes}, room=chat_id)
        
    if hidden_deletes:
        hide_obj_ids = [ObjectId(mid) for mid in hidden_deletes]
        messages_collection.update_many(
            {'_id': {'$in': hide_obj_ids}},
            {'$addToSet': {'hidden_from': user_id}}
        )
        emit('messages_deleted', {'chat_id': chat_id, 'msg_ids': hidden_deletes}, to=user_id)

@socketio.on('rename_chat')
def rename_chat(data):
    user_id = session.get('user_id')
    chat_id = data['chat_id']
    if not user_id or not check_chat_owner(chat_id, user_id): return
    chats_collection.update_one({'_id': ObjectId(chat_id)}, {'$set': {'name': data['new_name']}})
    emit('chat_renamed', {'chat_id': chat_id, 'new_name': data['new_name']}, room=chat_id)

@socketio.on('delete_chat')
def delete_chat(chat_id):
    user_id = session.get('user_id')
    if not user_id or not check_chat_owner(chat_id, user_id): return
    for msg in messages_collection.find({'chat_id': chat_id}): destroy_cloudinary_file(msg)
    chats_collection.delete_one({'_id': ObjectId(chat_id)})
    messages_collection.delete_many({'chat_id': chat_id})
    emit('chat_deleted', chat_id, room=chat_id)

@socketio.on('unfriend')
def unfriend(chat_id):
    user_id = session.get('user_id')
    if not user_id: return
    chat = chats_collection.find_one({'_id': ObjectId(chat_id), 'type': 'direct', 'participants': user_id})
    if not chat: return
    
    participants = chat.get('participants', [])
    friend_requests_collection.delete_many({
        'status': 'accepted',
        'sender_id': {'$in': participants},
        'receiver_id': {'$in': participants}
    })
    
    for msg in messages_collection.find({'chat_id': chat_id}): destroy_cloudinary_file(msg)
    chats_collection.delete_one({'_id': ObjectId(chat_id)})
    messages_collection.delete_many({'chat_id': chat_id})
    emit('chat_deleted', chat_id, room=chat_id)

def check_todo_owner(list_id, user_id): return todo_lists_collection.find_one({'_id': ObjectId(list_id), 'user_id': user_id}) is not None

@socketio.on('create_todo_list')
def create_todo_list():
    user_id = session.get('user_id')
    if not user_id: return
    list_id = str(todo_lists_collection.insert_one({'name': 'New Todo List', 'user_id': user_id}).inserted_id)
    emit('todo_list_created', {'id': list_id, 'name': 'New Todo List'}, to=user_id)

@socketio.on('rename_todo_list')
def rename_todo_list(data):
    user_id = session.get('user_id')
    list_id = data['list_id']
    if not user_id or not check_todo_owner(list_id, user_id): return
    todo_lists_collection.update_one({'_id': ObjectId(list_id)}, {'$set': {'name': data['new_name']}})
    emit('todo_list_renamed', {'list_id': list_id, 'new_name': data['new_name']}, to=user_id)

@socketio.on('delete_todo_list')
def delete_todo_list(list_id):
    user_id = session.get('user_id')
    if not user_id or not check_todo_owner(list_id, user_id): return
    todo_lists_collection.delete_one({'_id': ObjectId(list_id)})
    todos_collection.delete_many({'list_id': list_id})
    emit('todo_list_deleted', list_id, to=user_id)

@socketio.on('request_todos')
def load_todos(list_id):
    print(f"LOADING TODOS FOR {list_id}", flush=True)
    user_id = session.get('user_id')
    if not user_id or not check_todo_owner(list_id, user_id): return
    todos = []
    for t in todos_collection.find({'list_id': list_id}).sort('order', 1):
        todos.append({
            'id': str(t['_id']), 'list_id': t['list_id'], 'parent_id': t.get('parent_id'),
            'text': t['text'], 'description': t.get('description', ''),
            'completed': t.get('completed', False), 'level': t.get('level', 0),
            'order': t.get('order', 0)
        })
    emit('load_todos', {'list_id': list_id, 'todos': todos}, to=user_id)

@socketio.on('add_todo')
def add_todo(data):
    user_id = session.get('user_id')
    list_id = data['list_id']
    if not user_id or not check_todo_owner(list_id, user_id): return
    
    new_todo = {
        'list_id': list_id, 'user_id': user_id,
        'parent_id': data.get('parent_id'), 'text': data['text'],
        'description': data.get('description', ''),
        'completed': False, 'level': data.get('level', 0),
        'order': data.get('order', 0)
    }
    todo_id = str(todos_collection.insert_one(new_todo).inserted_id)
    new_todo['id'] = todo_id
    new_todo.pop('_id', None)
    new_todo.pop('user_id', None)
    emit('todo_added', new_todo, to=user_id)

@socketio.on('add_todos_bulk')
def add_todos_bulk(data):
    user_id = session.get('user_id')
    list_id = data['list_id']
    if not user_id or not check_todo_owner(list_id, user_id): return
    
    id_map = {}
    new_todos = []
    for t in data['todos']:
        new_id = str(ObjectId())
        id_map[t['temp_id']] = new_id
        new_todo = {
            '_id': ObjectId(new_id),
            'list_id': list_id, 'user_id': user_id,
            'parent_id': id_map.get(t.get('parent_temp_id')) if t.get('parent_temp_id') else None,
            'text': t['text'],
            'description': t.get('description', ''),
            'completed': False, 'level': t.get('level', 0),
            'order': t.get('order', 0)
        }
        new_todos.append(new_todo)
        
    if new_todos: todos_collection.insert_many(new_todos)
    emit('todos_imported', {'list_id': list_id}, to=user_id)

@socketio.on('update_todo')
def update_todo(data):
    user_id = session.get('user_id')
    list_id = data['list_id']
    if not user_id or not check_todo_owner(list_id, user_id): return
    
    update_fields = {}
    if 'text' in data: update_fields['text'] = data['text']
    if 'description' in data: update_fields['description'] = data['description']
    if 'completed' in data: update_fields['completed'] = data['completed']
    
    todos_collection.update_one({'_id': ObjectId(data['id'])}, {'$set': update_fields})
    emit('todo_updated', data, to=user_id)

@socketio.on('delete_todo')
def delete_todo(data):
    user_id = session.get('user_id')
    list_id = data['list_id']
    todo_id = data['todo_id']
    if not user_id or not check_todo_owner(list_id, user_id): return
    
    all_todos = list(todos_collection.find({'list_id': list_id}))
    def get_descendants(tid):
        desc = []
        for t in all_todos:
            if t.get('parent_id') == tid:
                desc.append(str(t['_id']))
                desc.extend(get_descendants(str(t['_id'])))
        return desc
        
    to_delete = [todo_id] + get_descendants(todo_id)
    object_ids = [ObjectId(tid) for tid in to_delete]
    todos_collection.delete_many({'_id': {'$in': object_ids}})
    emit('todos_deleted', {'list_id': list_id, 'todo_ids': to_delete}, to=user_id)

@socketio.on('reorder_todos')
def reorder_todos(data):
    user_id = session.get('user_id')
    list_id = data['list_id']
    if not user_id or not check_todo_owner(list_id, user_id): return
    for item in data['updates']:
        todos_collection.update_one(
            {'_id': ObjectId(item['id'])},
            {'$set': {
                'parent_id': item.get('parent_id'),
                'level': item.get('level', 0),
                'order': item.get('order', 0)
            }}
        )
    emit('todos_reordered', {'list_id': list_id}, to=user_id)

# --- REMINDERS SOCKETS ---
def check_reminder_list_owner(list_id, user_id): 
    return reminder_lists_collection.find_one({'_id': ObjectId(list_id), 'user_id': user_id}) is not None

@socketio.on('request_reminder_lists')
def load_reminder_lists():
    user_id = session.get('user_id')
    if not user_id: return
    lists = [{'id': str(l['_id']), 'name': l.get('name', 'New List')} for l in reminder_lists_collection.find({'user_id': user_id})]
    emit('load_reminder_lists', lists, to=user_id)

@socketio.on('create_reminder_list')
def create_reminder_list(data):
    user_id = session.get('user_id')
    if not user_id: return
    list_id = str(reminder_lists_collection.insert_one({'name': data.get('name', 'New List'), 'user_id': user_id}).inserted_id)
    emit('reminder_list_created', {'id': list_id, 'name': data.get('name', 'New List')}, to=user_id)

@socketio.on('request_reminders')
def load_reminders(list_id):
    user_id = session.get('user_id')
    # Use 'all' 'today' or 'scheduled' for smart filters, otherwise check ownership
    if list_id not in ['all', 'today', 'scheduled', 'flagged']:
        if not user_id or not check_reminder_list_owner(list_id, user_id): return
        query = {'list_id': list_id}
    else:
        query = {'user_id': user_id} # Frontend filters smart views

    reminders = []
    for r in reminders_collection.find(query):
        reminders.append({
            'id': str(r['_id']), 'list_id': r['list_id'], 
            'text': r['text'], 'notes': r.get('notes', ''),
            'completed': r.get('completed', False), 'flagged': r.get('flagged', False),
            'parsed_date': r.get('parsed_date', None) # ISO string
        })
    emit('load_reminders', {'list_id': list_id, 'reminders': reminders}, to=user_id)

@socketio.on('add_reminder')
def add_reminder(data):
    user_id = session.get('user_id')
    if not user_id: return
    
    new_reminder = {
        'list_id': data['list_id'], 'user_id': user_id,
        'text': data['text'], 'notes': data.get('notes', ''),
        'completed': False, 'flagged': data.get('flagged', False),
        'parsed_date': data.get('parsed_date', None)
    }
    r_id = str(reminders_collection.insert_one(new_reminder).inserted_id)
    new_reminder['id'] = r_id
    new_reminder.pop('_id', None)
    new_reminder.pop('user_id', None)
    emit('reminder_added', new_reminder, to=user_id)

@socketio.on('update_reminder')
def update_reminder(data):
    user_id = session.get('user_id')
    if not user_id: return
    update_fields = {}
    for key in ['text', 'notes', 'completed', 'flagged', 'parsed_date', 'list_id']:
        if key in data: update_fields[key] = data[key]
    
    reminders_collection.update_one({'_id': ObjectId(data['id'])}, {'$set': update_fields})
    emit('reminder_updated', data, to=user_id)

@socketio.on('delete_reminder')
def delete_reminder(data):
    user_id = session.get('user_id')
    r_id = data['id']
    if not user_id: return
    reminders_collection.delete_one({'_id': ObjectId(r_id)})
    emit('reminder_deleted', {'id': r_id}, to=user_id)

@socketio.on('rename_reminder_list')
def rename_reminder_list(data):
    user_id = session.get('user_id')
    list_id = data['list_id']
    if not user_id or not check_reminder_list_owner(list_id, user_id): return
    reminder_lists_collection.update_one({'_id': ObjectId(list_id)}, {'$set': {'name': data['new_name']}})
    emit('reminder_list_renamed', {'list_id': list_id, 'new_name': data['new_name']}, to=user_id)

@socketio.on('delete_reminder_list')
def delete_reminder_list(list_id):
    user_id = session.get('user_id')
    if not user_id or not check_reminder_list_owner(list_id, user_id): return
    reminder_lists_collection.delete_one({'_id': ObjectId(list_id)})
    reminders_collection.delete_many({'list_id': list_id}) # Deletes all tasks inside it too!
    emit('reminder_list_deleted', list_id, to=user_id)

# --- PLANNER SOCKETS ---
def check_plan_owner(plan_id, user_id): 
    return plans_collection.find_one({'_id': ObjectId(plan_id), 'user_id': user_id}) is not None

@socketio.on('request_plans')
def load_plans():
    user_id = session.get('user_id')
    if not user_id: return
    plans = [{'id': str(p['_id']), 'name': p.get('name', 'New Plan'), 'category': p.get('category', 'Blank')} for p in plans_collection.find({'user_id': user_id})]
    emit('load_plans', plans, to=user_id)

@socketio.on('create_plan')
def create_plan(data):
    user_id = session.get('user_id')
    if not user_id: return
    new_plan = {'name': data.get('name', 'New Project'), 'category': data.get('category', 'Blank'), 'user_id': user_id}
    plan_id = str(plans_collection.insert_one(new_plan).inserted_id)
    emit('plan_created', {'id': plan_id, 'name': new_plan['name'], 'category': new_plan['category']}, to=user_id)

@socketio.on('request_plan_nodes')
def request_plan_nodes(plan_id):
    user_id = session.get('user_id')
    if not user_id or not check_plan_owner(plan_id, user_id): return
    nodes = []
    for n in plan_nodes_collection.find({'plan_id': plan_id}).sort('created_at', 1):
        n['id'] = str(n['_id'])
        n.pop('_id', None)
        n.pop('user_id', None)
        nodes.append(n)
    emit('load_plan_nodes', {'plan_id': plan_id, 'nodes': nodes}, to=user_id)

@socketio.on('add_plan_node')
def add_plan_node(data):
    user_id = session.get('user_id')
    plan_id = data.get('plan_id')
    if not user_id or not check_plan_owner(plan_id, user_id): return
    
    new_node = {
        'plan_id': plan_id, 'user_id': user_id, 'parent_id': data.get('parent_id'),
        'title': data.get('title', ''), 'description': data.get('description', ''),
        'status': data.get('status', 'todo'), 'start_date': data.get('start_date'),
        'due_date': data.get('due_date'), 'time_estimate': data.get('time_estimate', ''),
        'attachments': data.get('attachments', []), 'created_at': datetime.now().isoformat()
    }
    node_id = str(plan_nodes_collection.insert_one(new_node).inserted_id)
    new_node['id'] = node_id
    new_node.pop('_id', None); new_node.pop('user_id', None)
    emit('plan_node_added', new_node, to=user_id)

@socketio.on('update_plan_node')
def update_plan_node(data):
    user_id = session.get('user_id')
    node_id = data.pop('id', None)
    if not user_id or not node_id: return
    # Assuming basic security check passed
    plan_nodes_collection.update_one({'_id': ObjectId(node_id)}, {'$set': data})
    data['id'] = node_id
    emit('plan_node_updated', data, to=user_id)

@socketio.on('rename_plan')
def rename_plan(data):
    user_id = session.get('user_id')
    plan_id = data.get('plan_id')
    if not user_id or not check_plan_owner(plan_id, user_id): return
    plans_collection.update_one({'_id': ObjectId(plan_id)}, {'$set': {'name': data['new_name']}})
    emit('plan_renamed', {'plan_id': plan_id, 'new_name': data['new_name']}, to=user_id)

@socketio.on('delete_plan')
def delete_plan(plan_id):
    user_id = session.get('user_id')
    if not user_id or not check_plan_owner(plan_id, user_id): return
    
    # --- Wipe associated Cloudinary files ---
    nodes = plan_nodes_collection.find({'plan_id': plan_id})
    for n in nodes:
        for att in n.get('attachments', []):
            if att.get('public_id'):
                try: cloudinary.uploader.destroy(att['public_id'], resource_type=att.get('resource_type', 'image'), invalidate=True)
                except Exception as e: print(f"Cloudinary Error: {e}")
                
    plans_collection.delete_one({'_id': ObjectId(plan_id)})
    plan_nodes_collection.delete_many({'plan_id': plan_id}) # Cascade delete nodes
    emit('plan_deleted', plan_id, to=user_id)

@socketio.on('delete_plan_node')
def delete_plan_node(data):
    user_id = session.get('user_id')
    plan_id = data.get('plan_id')
    node_id = data.get('node_id')
    if not user_id or not check_plan_owner(plan_id, user_id): return
    
    all_nodes = list(plan_nodes_collection.find({'plan_id': plan_id}))
    def get_descendants(nid):
        desc = []
        for n in all_nodes:
            if n.get('parent_id') == nid:
                desc.append(str(n['_id']))
                desc.extend(get_descendants(str(n['_id'])))
        return desc
        
    to_delete = [node_id] + get_descendants(node_id)
    object_ids = [ObjectId(nid) for nid in to_delete]
    
    # --- Wipe associated Cloudinary files ---
    for n in all_nodes:
        if str(n['_id']) in to_delete:
            for att in n.get('attachments', []):
                if att.get('public_id'):
                    try: cloudinary.uploader.destroy(att['public_id'], resource_type=att.get('resource_type', 'image'), invalidate=True)
                    except Exception as e: print(f"Cloudinary Error: {e}")
                    
    plan_nodes_collection.delete_many({'_id': {'$in': object_ids}})
    emit('plan_nodes_deleted', {'plan_id': plan_id, 'node_ids': to_delete}, to=user_id)

if __name__ == '__main__':
    # Grab the port Render gives us, or default to 5000 for local testing
    port = int(os.environ.get("PORT", 10000))
    # debug=False is mandatory for production to prevent security leaks!
    socketio.run(app, host='0.0.0.0', port=port, debug=False)