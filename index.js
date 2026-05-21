const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
require('dotenv').config();
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');

const app = express();
const port = process.env.PORT || 5000;

// Rate Limiters
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many requests, please try again later.' }
});

const authLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 30,
  message: { message: 'Too many auth requests, please slow down.' }
});

// Middleware
app.use(cors({
  origin: [
    'http://localhost:5173',
    'http://localhost:5174',
    'https://ideavault-react.web.app',
    'https://ideavault-react.firebaseapp.com'
  ],
  credentials: true
}));
app.use(express.json());
app.use(generalLimiter); // apply to all routes

// MongoDB Connection URI
const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.abcde.mongodb.net/?retryWrites=true&w=majority`;
// Fallback local URI for testing/dev if no credentials provided
const localUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/ideavault";
const finalUri = (process.env.DB_USER && process.env.DB_PASS) ? uri : localUri;

const client = new MongoClient(finalUri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  }
});

// Verification Middleware
const verifyToken = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return res.status(401).send({ message: 'unauthorized access: token missing' });
  }
  const token = authHeader.split(' ')[1];
  jwt.verify(token, process.env.JWT_SECRET || 'ideavault_jwt_secret_key_12345', (err, decoded) => {
    if (err) {
      return res.status(403).send({ message: 'forbidden access: token invalid or expired' });
    }
    req.decoded = decoded;
    next();
  });
};

async function run() {
  try {
    // Connect to database
    // Note: client.connect() is optional from mongodb v4.7 onwards but we'll do it inside db retrieval
    const db = client.db("ideavaultDB");
    const ideasCollection = db.collection("ideas");
    const commentsCollection = db.collection("comments");

    console.log("Connected to MongoDB successfully!");

    // JWT Generate Route (auth-specific rate limit applied)
    app.post('/jwt', authLimiter, async (req, res) => {
      const user = req.body;
      const token = jwt.sign(user, process.env.JWT_SECRET || 'ideavault_jwt_secret_key_12345', {
        expiresIn: '7d'
      });
      res.send({ token });
    });

    // -------------------------------------------------------------
    // IDEAS API ENDPOINTS
    // -------------------------------------------------------------

    // 1. GET /ideas - Fetch ideas with search (title) and category filter
    app.get('/ideas', async (req, res) => {
      try {
        const { search, category, page, limit } = req.query;
        let query = {};

        if (search) {
          query.title = { $regex: search, $options: 'i' };
        }
        if (category && category !== 'All') {
          query.category = category;
        }

        const pageNum = parseInt(page) || 1;
        const limitNum = parseInt(limit) || 0; // 0 = no limit (return all)
        const skip = limitNum > 0 ? (pageNum - 1) * limitNum : 0;

        const total = await ideasCollection.countDocuments(query);
        const ideas = await ideasCollection
          .find(query)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limitNum)
          .toArray();

        res.send({ ideas, total, page: pageNum, limit: limitNum });
      } catch (error) {
        res.status(500).send({ message: 'Error retrieving ideas', error: error.message });
      }
    });

    // 2. GET /ideas/trending - Limit 6 ideas (sorted by creation date & comments)
    app.get('/ideas/trending', async (req, res) => {
      try {
        // Sort by commentCount descending first, then by createdAt descending, limit 6
        const trending = await ideasCollection
          .find({})
          .sort({ commentCount: -1, createdAt: -1 })
          .limit(6)
          .toArray();
        res.send(trending);
      } catch (error) {
        res.status(500).send({ message: 'Error retrieving trending ideas', error: error.message });
      }
    });

    // 3. GET /ideas/user/:email - Fetch ideas created by a specific user (Protected)
    app.get('/ideas/user/:email', verifyToken, async (req, res) => {
      try {
        const email = req.params.email;
        // Strict ownership check
        if (req.decoded.email !== email) {
          return res.status(403).send({ message: 'Forbidden: Access denied' });
        }
        const query = { creatorEmail: email };
        const result = await ideasCollection.find(query).sort({ createdAt: -1 }).toArray();
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: 'Error retrieving user ideas', error: error.message });
      }
    });

    // 4. GET /ideas/:id - Fetch details of a single idea (Protected)
    app.get('/ideas/:id', verifyToken, async (req, res) => {
      try {
        const id = req.params.id;
        const query = { _id: new ObjectId(id) };
        const idea = await ideasCollection.findOne(query);
        if (!idea) {
          return res.status(404).send({ message: 'Idea not found' });
        }
        res.send(idea);
      } catch (error) {
        res.status(500).send({ message: 'Error retrieving idea details', error: error.message });
      }
    });

    // 5. POST /ideas - Create new idea (Protected)
    app.post('/ideas', verifyToken, async (req, res) => {
      try {
        const newIdea = req.body;
        // Make sure fields are present and standard
        const ideaToInsert = {
          title: newIdea.title,
          shortDescription: newIdea.shortDescription,
          detailedDescription: newIdea.detailedDescription,
          category: newIdea.category,
          tags: Array.isArray(newIdea.tags) ? newIdea.tags : (newIdea.tags ? newIdea.tags.split(',').map(t => t.trim()) : []),
          imageUrl: newIdea.imageUrl || 'https://images.unsplash.com/photo-1486406146926-c627a92ad1ab?q=80&w=600',
          budget: newIdea.budget || '',
          targetAudience: newIdea.targetAudience,
          problemStatement: newIdea.problemStatement,
          proposedSolution: newIdea.proposedSolution,
          creatorEmail: req.decoded.email,
          creatorName: newIdea.creatorName || req.decoded.name || 'Anonymous',
          creatorPhoto: newIdea.creatorPhoto || '',
          createdAt: new Date(),
          commentCount: 0
        };

        const result = await ideasCollection.insertOne(ideaToInsert);
        res.status(201).send(result);
      } catch (error) {
        res.status(500).send({ message: 'Error creating idea', error: error.message });
      }
    });

    // 6. PUT /ideas/:id - Update idea (Protected, creator only)
    app.put('/ideas/:id', verifyToken, async (req, res) => {
      try {
        const id = req.params.id;
        const filter = { _id: new ObjectId(id) };
        
        // Find existing idea to verify creator
        const existingIdea = await ideasCollection.findOne(filter);
        if (!existingIdea) {
          return res.status(404).send({ message: 'Idea not found' });
        }
        if (existingIdea.creatorEmail !== req.decoded.email) {
          return res.status(403).send({ message: 'Forbidden: You can only edit your own ideas' });
        }

        const updateData = req.body;
        const updateDoc = {
          $set: {
            title: updateData.title,
            shortDescription: updateData.shortDescription,
            detailedDescription: updateData.detailedDescription,
            category: updateData.category,
            tags: Array.isArray(updateData.tags) ? updateData.tags : (updateData.tags ? updateData.tags.split(',').map(t => t.trim()) : []),
            imageUrl: updateData.imageUrl,
            budget: updateData.budget,
            targetAudience: updateData.targetAudience,
            problemStatement: updateData.problemStatement,
            proposedSolution: updateData.proposedSolution,
            updatedAt: new Date()  // track last modified timestamp
          }
        };

        const result = await ideasCollection.updateOne(filter, updateDoc);
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: 'Error updating idea', error: error.message });
      }
    });

    // 7. DELETE /ideas/:id - Delete idea (Protected, creator only)
    app.delete('/ideas/:id', verifyToken, async (req, res) => {
      try {
        const id = req.params.id;
        const filter = { _id: new ObjectId(id) };

        // Verify creator
        const existingIdea = await ideasCollection.findOne(filter);
        if (!existingIdea) {
          return res.status(404).send({ message: 'Idea not found' });
        }
        if (existingIdea.creatorEmail !== req.decoded.email) {
          return res.status(403).send({ message: 'Forbidden: You can only delete your own ideas' });
        }

        // Delete all comments associated with this idea first
        await commentsCollection.deleteMany({ ideaId: id });

        const result = await ideasCollection.deleteOne(filter);
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: 'Error deleting idea', error: error.message });
      }
    });

    // -------------------------------------------------------------
    // COMMENTS API ENDPOINTS
    // -------------------------------------------------------------

    // 1. GET /comments/:ideaId - Fetch all comments for an idea
    app.get('/comments/:ideaId', async (req, res) => {
      try {
        const ideaId = req.params.ideaId;
        const result = await commentsCollection
          .find({ ideaId: ideaId })
          .sort({ timestamp: -1 })
          .toArray();
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: 'Error retrieving comments', error: error.message });
      }
    });

    // 2. POST /comments - Add comment (Protected)
    app.post('/comments', verifyToken, async (req, res) => {
      try {
        const commentData = req.body;
        const newComment = {
          ideaId: commentData.ideaId,
          userEmail: req.decoded.email,
          userName: commentData.userName || 'Anonymous',
          userPhoto: commentData.userPhoto || '',
          text: commentData.text,
          timestamp: new Date()
        };

        const result = await commentsCollection.insertOne(newComment);

        // Update comment count on idea
        await ideasCollection.updateOne(
          { _id: new ObjectId(commentData.ideaId) },
          { $inc: { commentCount: 1 } }
        );

        res.status(201).send(result);
      } catch (error) {
        res.status(500).send({ message: 'Error creating comment', error: error.message });
      }
    });

    // 3. PUT /comments/:id - Update comment (Protected, owner only)
    app.put('/comments/:id', verifyToken, async (req, res) => {
      try {
        const id = req.params.id;
        const filter = { _id: new ObjectId(id) };

        const comment = await commentsCollection.findOne(filter);
        if (!comment) {
          return res.status(404).send({ message: 'Comment not found' });
        }
        if (comment.userEmail !== req.decoded.email) {
          return res.status(403).send({ message: 'Forbidden: You can only edit your own comments' });
        }

        const updateDoc = {
          $set: {
            text: req.body.text,
            timestamp: new Date() // update timestamp to show edited
          }
        };

        const result = await commentsCollection.updateOne(filter, updateDoc);
        res.send(result);
      } catch (error) {
        res.status(500).send({ message: 'Error updating comment', error: error.message });
      }
    });

    // 4. DELETE /comments/:id - Delete comment (Protected, owner only)
    app.delete('/comments/:id', verifyToken, async (req, res) => {
      try {
        const id = req.params.id;
        const filter = { _id: new ObjectId(id) };

        const comment = await commentsCollection.findOne(filter);
        if (!comment) {
          return res.status(404).send({ message: 'Comment not found' });
        }
        if (comment.userEmail !== req.decoded.email) {
          return res.status(403).send({ message: 'Forbidden: You can only delete your own comments' });
        }

        const ideaId = comment.ideaId;
        const result = await commentsCollection.deleteOne(filter);

        // Decrement comment count on idea
        await ideasCollection.updateOne(
          { _id: new ObjectId(ideaId) },
          { $inc: { commentCount: -1 } }
        );

        res.send(result);
      } catch (error) {
        res.status(500).send({ message: 'Error deleting comment', error: error.message });
      }
    });

    // -------------------------------------------------------------
    // INTERACTIONS API ENDPOINTS
    // -------------------------------------------------------------

    // GET /interactions/:email - Retrieve ideas commented on by user (Protected)
    app.get('/interactions/:email', verifyToken, async (req, res) => {
      try {
        const email = req.params.email;
        if (req.decoded.email !== email) {
          return res.status(403).send({ message: 'Forbidden: Access denied' });
        }

        // Aggregate unique ideaIds this user commented on
        const userComments = await commentsCollection
          .find({ userEmail: email })
          .project({ ideaId: 1, _id: 0 })
          .toArray();

        const uniqueIdeaIds = [...new Set(userComments.map(c => c.ideaId))];

        if (uniqueIdeaIds.length === 0) {
          return res.send([]);
        }

        const objectIds = uniqueIdeaIds.map(id => {
          try {
            return new ObjectId(id);
          } catch(e) {
            return null;
          }
        }).filter(id => id !== null);

        const commentedIdeas = await ideasCollection
          .find({ _id: { $in: objectIds } })
          .sort({ createdAt: -1 })
          .toArray();

        res.send(commentedIdeas);
      } catch (error) {
        res.status(500).send({ message: 'Error retrieving user interactions', error: error.message });
      }
    });

  } catch (error) {
    console.error("Database connection/logic error:", error);
  }
}

run().catch(console.dir);

// Health Check Endpoint
app.get('/health', (req, res) => {
  res.send({
    status: 'ok',
    uptime: process.uptime().toFixed(2) + 's',
    timestamp: new Date().toISOString()
  });
});

// Root Endpoint
app.get('/', (req, res) => {
  res.send('IdeaVault API Server is running');
});

// Start Server
app.listen(port, () => {
  console.log(`Server is listening on port ${port}`);
});
