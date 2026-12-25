import socketio
import requests

sio = socketio.Client()
session = requests.Session()

# Login first
res = session.post('http://127.0.0.1:5000/login', data={'username': 'Mantrab', 'password': 'password'}) # Replace with real if I knew it

@sio.event
def connect():
    print("Connected to server")
    # Need to send auth cookies
    sio.emit('request_todos', '6a19547bb200d195b54df299')

@sio.on('load_todos')
def on_load_todos(data):
    print("GOT TODOS:", len(data['todos']))

# How to pass cookies to sio.connect?
# ... I don't know the password to log in.
