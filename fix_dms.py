from pymongo import MongoClient
import os
from dotenv import load_dotenv
from datetime import datetime

load_dotenv()

client = MongoClient(os.getenv('MONGO_URI'))
db = client['tsync_database']

for req in db.friend_requests.find({'status': 'accepted'}):
    existing = db.chats.find_one({
        'type': 'direct',
        'participants': {'$all': [req['sender_id'], req['receiver_id']]}
    })
    if not existing:
        print(f"Creating missing DM for {req['sender_id']} and {req['receiver_id']}")
        db.chats.insert_one({
            'type': 'direct',
            'participants': [req['sender_id'], req['receiver_id']],
            'created_at': datetime.utcnow()
        })
        
print("Done fixing DMs.")
