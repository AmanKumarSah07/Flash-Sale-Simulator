'use strict';

require('dotenv').config();
const { Pool } = require('pg');

/**
 * PostgreSQL connection pool configured from environment variables.
 * Uses a pool of up to 20 connections to handle concurrent requests efficiently.
 */
const pool = new Pool({
  host: process.env.POSTGRES_HOST || 'localhost',
  port: parseInt(process.env.POSTGRES_PORT, 10) || 5432,
  database: process.env.POSTGRES_DB || 'flashsale',
  user: process.env.POSTGRES_USER,
  password: process.env.POSTGRES_PASSWORD,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
  console.error('[PostgreSQL] Unexpected pool error:', err.message);
});

/**
 * Execute a query against the PostgreSQL pool.
 *
 * @param {string} text - SQL query string with parameterised placeholders ($1, $2, …).
 * @param {Array} [params=[]] - Ordered parameter values to bind.
 * @returns {Promise<import('pg').QueryResult>} The query result.
 */
const query = (text, params = []) => pool.query(text, params);

/**
 * Retrieve a dedicated client from the pool for use in multi-statement transactions.
 * The caller is responsible for calling `client.release()` when finished.
 *
 * @returns {Promise<import('pg').PoolClient>} A checked-out pool client.
 */
const getClient = () => pool.getClient();

/**
 * Test the database connection by executing a lightweight query.
 *
 * @returns {Promise<boolean>} `true` if connected, `false` otherwise.
 */
const testConnection = async () => {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch (_err) {
    return false;
  }
};

module.exports = { pool, query, getClient, testConnection };
