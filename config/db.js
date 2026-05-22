/**
 * Database Configuration Module for IdeaVault API
 * Centralizes MongoDB connection setup, collection references, and connection monitoring
 */

const { MongoClient, ServerApiVersion } = require('mongodb');

// MongoDB Connection URI construction
const atlasUri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.6wqb9pz.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;
const localUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/ideavault';

// Use Atlas if valid credentials are provided, otherwise fall back to local
const connectionUri = (process.env.DB_USER && process.env.DB_PASS && !process.env.DB_USER.includes('your_'))
  ? atlasUri
  : localUri;

// MongoDB client with recommended server API settings
const client = new MongoClient(connectionUri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  }
});

// Database and collection references
const DB_NAME = 'ideavaultDB';
const db = client.db(DB_NAME);

const collections = {
  ideas: db.collection('ideas'),
  comments: db.collection('comments')
};

/**
 * Verifies the database connection by sending a ping command
 * @returns {Promise<boolean>} True if connection is healthy
 */
async function checkConnection() {
  try {
    await client.db('admin').command({ ping: 1 });
    return true;
  } catch (error) {
    console.error('MongoDB connection check failed:', error.message);
    return false;
  }
}

/**
 * Gracefully closes the MongoDB connection
 * Used during server shutdown to prevent connection leaks
 */
async function closeConnection() {
  try {
    await client.close();
    console.log('MongoDB connection closed gracefully.');
  } catch (error) {
    console.error('Error closing MongoDB connection:', error.message);
  }
}

module.exports = {
  client,
  db,
  collections,
  checkConnection,
  closeConnection,
  DB_NAME
};
