from pymongo import MongoClient
import os
from dotenv import load_dotenv

load_dotenv()
client = MongoClient(os.getenv('MONGO_URI', 'mongodb://localhost:27017/'))
db = client['tsync_database']
print("Lists count:", db.todo_lists.count_documents({}))
for l in db.todo_lists.find().limit(3):
    print(l)
print("Todos count:", db.todos.count_documents({}))
for t in db.todos.find().limit(3):
    print(t)
