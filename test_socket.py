import socketio
import requests
import time

sio = socketio.Client()
s = requests.Session()

# Log in using the test account
login_res = s.post('http://127.0.0.1:5000/login', json={'username': 'Mantrab', 'password': 'password'})

# Pass cookies to socketio
sio.connect('http://127.0.0.1:5000', headers={'Cookie': '; '.join([f"{c.name}={c.value}" for c in s.cookies])})

@sio.event
def connect():
    print("Connected!", flush=True)
    sio.emit('request_todos', '6a19547bb200d195b54df299')

@sio.on('load_todos')
def on_load_todos(data):
    print(f"Received {len(data['todos'])} todos!", flush=True)
    sio.disconnect()

time.sleep(3)
