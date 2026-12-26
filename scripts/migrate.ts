/**
 * Database Migration Script — single source of truth for schema setup.
 *
 * Run:  npm run migrate
 *
 * Fresh setup: creates all tables, indexes, and optional admin seed.
 * Existing DB: idempotent CREATE IF NOT EXISTS + ADD COLUMN IF NOT EXISTS upgrades.
 *
 * For one-off schema experiments during development, run SQL in the terminal.
 * When a change is confirmed, add it here and re-run migrate.
 */

import { neon } from "@neondatabase/serverless"
import * as dotenv from "dotenv"
import { migrateStoredProductLink } from "../lib/product-links"
import {
  DEFAULT_MANUAL_ENTRY_CATEGORIES,
  MANUAL_ENTRY_MASTER_CATEGORY,
  buildManualEntryDescription,
  normalizeManualEntryCategory,
  parseManualEntryCategoryFromDescription,
  parseManualEntryDetailFromDescription,
} from "../lib/manual-entry-categories"

dotenv.config({ path: ".env.local" })
dotenv.config()

async function hashPassword(password: string): Promise<string> {
  const encoder = new TextEncoder()
  const data = encoder.encode(password)
  const hashBuffer = await crypto.subtle.digest("SHA-256", data)
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

const DATABASE_URL =
  process.env.NEON_DATABASE_URL ||
  process.env.NEON_POSTGRES_URL ||
  process.env.NEON_POSTGRES_URL_NON_POOLING ||
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL

if (!DATABASE_URL) {
  console.error("✗ No database URL found in environment variables")
  process.exit(1)
}

function isLocalDatabaseUrl(url: string): boolean {
  try {
    const normalized = url.replace(/^postgres:\/\//, "postgresql://")
    const host = new URL(normalized).hostname
    return host === "localhost" || host === "127.0.0.1" || host === "::1"
  } catch {
    return false
  }
}

function createSqlClient(url: string) {
  if (isLocalDatabaseUrl(url)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const postgres = require("postgres") as (url: string, options?: Record<string, unknown>) => any
    return postgres(url, { max: 1, onnotice: () => { } })
  }
  return neon(url)
}

const sql = createSqlClient(DATABASE_URL)

async function run(label: string, fn: () => Promise<any>) {
  try {
    await fn()
    console.log(`  ✓ ${label}`)
  } catch (error: any) {
    console.error(`  ✗ ${label}:`, error.message ?? error)
    throw error
  }
}

async function runSafe(label: string, fn: () => Promise<any>) {
  try {
    await fn()
    console.log(`  ✓ ${label}`)
  } catch (error: any) {
    console.log(`  ⚠ ${label}: ${error.message ?? error} (skipped)`)
  }
}

async function createTables() {
  console.log("\n── Creating tables ──\n")

  await run("companies", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS companies (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255),
        phone VARCHAR(50),
        address TEXT,
        description TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("devices", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS devices (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255) NOT NULL,
        password_hash TEXT NOT NULL,
        company_id INTEGER,
        currency VARCHAR(10) DEFAULT 'QAR',
        logo_url TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("admins", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS admins (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL DEFAULT 'Admin',
        email VARCHAR(255) NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        auth_token TEXT,
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("platform_settings", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS platform_settings (
        id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        platform_name TEXT,
        brand_logo_url TEXT,
        brand_icon_url TEXT,
        admin_dashboard_pin_hash TEXT,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
    await sql`
      INSERT INTO platform_settings (id)
      VALUES (1)
      ON CONFLICT (id) DO NOTHING
    `
  })

  await run("customers", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS customers (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255),
        phone VARCHAR(50),
        address TEXT,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("customer_addresses", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS customer_addresses (
        id SERIAL PRIMARY KEY,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        phone VARCHAR(50),
        city VARCHAR(255),
        district VARCHAR(255),
        state VARCHAR(255),
        pincode VARCHAR(20),
        street TEXT,
        landmark VARCHAR(255),
        address_type VARCHAR(50),
        is_default BOOLEAN DEFAULT false,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("product_categories", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS product_categories (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        parent_id INTEGER,
        company_id INTEGER,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP
      )
    `
  })

  await run("products", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS products (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        company_name VARCHAR(255),
        category VARCHAR(255),
        category_id INTEGER,
        description TEXT,
        price DECIMAL(10, 2) NOT NULL,
        wholesale_price DECIMAL(10, 2) DEFAULT 0,
        msp DECIMAL(10, 2) DEFAULT 0,
        mrp DECIMAL(12, 2) DEFAULT 0,
        barcode VARCHAR(255),
        image_url TEXT,
        image_urls JSONB DEFAULT '[]',
        video_url TEXT,
        media_items JSONB DEFAULT '[]'::jsonb,
        amazon_status VARCHAR(20) DEFAULT 'not_listed',
        flipkart_status VARCHAR(20) DEFAULT 'not_listed',
        meesho_status VARCHAR(20) DEFAULT 'not_listed',
        own_ecom_status VARCHAR(20) DEFAULT 'active',
        trending BOOLEAN DEFAULT false,
        shelf VARCHAR(255),
        color VARCHAR(255),
        size VARCHAR(255),
        suitable_for TEXT,
        attributes JSONB DEFAULT '[]',
        link TEXT,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("product_stock_history", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS product_stock_history (
        id SERIAL PRIMARY KEY,
        product_id INTEGER NOT NULL,
        device_id INTEGER,
        quantity INTEGER NOT NULL,
        type VARCHAR(50) NOT NULL,
        reference_id INTEGER,
        reference_type VARCHAR(50),
        notes TEXT,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("product_device_stock", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS product_device_stock (
        id SERIAL PRIMARY KEY,
        product_id INTEGER NOT NULL,
        device_id INTEGER NOT NULL,
        stock INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(product_id, device_id)
      )
    `
  })

  await run("suppliers", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS suppliers (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        phone VARCHAR(50) NOT NULL,
        email VARCHAR(255),
        address TEXT,
        created_by INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `
  })

  await run("sales", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS sales (
        id SERIAL PRIMARY KEY,
        customer_id INTEGER,
        total_amount DECIMAL(12,2),
        total_cost DECIMAL(12,2) DEFAULT 0,
        status VARCHAR(50),
        sale_date TIMESTAMP DEFAULT NOW(),
        device_id INTEGER,
        payment_method VARCHAR(50),
        discount DECIMAL(12,2) DEFAULT 0,
        received_amount DECIMAL(12,2) DEFAULT 0,
        staff_id INTEGER,
        sale_type VARCHAR(20) DEFAULT 'product',
        created_by INTEGER,
        shipping_date TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("tracking_events", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS tracking_events (
        id SERIAL PRIMARY KEY,
        sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        tracking_id VARCHAR(255),
        status VARCHAR(100) NOT NULL,
        location VARCHAR(255),
        description TEXT,
        event_at TIMESTAMP DEFAULT NOW(),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("sale_items", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS sale_items (
        id SERIAL PRIMARY KEY,
        sale_id INTEGER NOT NULL,
        product_id INTEGER,
        quantity INTEGER NOT NULL,
        price DECIMAL(10,2) NOT NULL,
        cost DECIMAL(12,2) DEFAULT 0,
        notes TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("purchases", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS purchases (
        id SERIAL PRIMARY KEY,
        supplier VARCHAR(255),
        total_amount DECIMAL(12,2),
        status VARCHAR(50),
        payment_method VARCHAR(50),
        purchase_status VARCHAR(50) DEFAULT 'Delivered',
        invoice_number VARCHAR(255),
        supplier_invoice_number VARCHAR(255),
        notes TEXT,
        purchase_type VARCHAR(50) DEFAULT 'Stock',
        received_amount DECIMAL(12,2) DEFAULT 0,
        purchase_date TIMESTAMP DEFAULT NOW(),
        device_id INTEGER,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("purchase_items", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS purchase_items (
        id SERIAL PRIMARY KEY,
        purchase_id INTEGER NOT NULL,
        product_id INTEGER,
        quantity INTEGER NOT NULL,
        price DECIMAL(10,2) NOT NULL,
        tax_percentage DECIMAL(5,2) DEFAULT 0,
        tax_amount DECIMAL(10,2) DEFAULT 0,
        line_total DECIMAL(10,2) NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("staff", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS staff (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        phone VARCHAR(50) NOT NULL,
        email VARCHAR(255),
        role VARCHAR(20) NOT NULL DEFAULT 'staff',
        position VARCHAR(100) NOT NULL,
        salary DECIMAL(10,2) NOT NULL,
        salary_date DATE NOT NULL,
        joined_on DATE NOT NULL,
        age INTEGER,
        id_card_number VARCHAR(100),
        address TEXT,
        is_active BOOLEAN DEFAULT true,
        device_id INTEGER NOT NULL,
        company_id INTEGER DEFAULT 1,
        created_by INTEGER NOT NULL,
        staff_password_hash TEXT,
        restricted_pages JSONB DEFAULT '[]'::jsonb,
        restricted_values JSONB DEFAULT '[]'::jsonb,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("staff_attendance", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS staff_attendance (
        id SERIAL PRIMARY KEY,
        company_id INTEGER REFERENCES companies(id) ON DELETE CASCADE,
        device_id INTEGER REFERENCES devices(id) ON DELETE CASCADE,
        staff_id INTEGER REFERENCES staff(id) ON DELETE CASCADE,
        date DATE NOT NULL,
        check_in TIMESTAMP,
        check_out TIMESTAMP,
        working_minutes INTEGER DEFAULT 0,
        late_minutes INTEGER DEFAULT 0,
        early_exit_minutes INTEGER DEFAULT 0,
        overtime_minutes INTEGER DEFAULT 0,
        status VARCHAR(50) DEFAULT 'Present',
        remarks TEXT,
        shift_id INTEGER,
        marked_by_admin_id INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(staff_id, date)
      )
    `
  })

  await run("services", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS services (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        category VARCHAR(100),
        price DECIMAL(10,2) NOT NULL,
        duration_minutes INTEGER DEFAULT 0,
        is_active BOOLEAN DEFAULT true,
        device_id INTEGER NOT NULL,
        company_id INTEGER DEFAULT 1,
        created_by INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("master_data", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS master_data (
        id SERIAL PRIMARY KEY,
        device_id INTEGER NOT NULL,
        category VARCHAR(50) NOT NULL,
        name VARCHAR(255) NOT NULL,
        code VARCHAR(50),
        contact_phone VARCHAR(50),
        contact_email VARCHAR(255),
        website VARCHAR(255),
        tracking_url_template VARCHAR(500),
        notes TEXT,
        metadata JSONB DEFAULT '{}'::jsonb,
        is_active BOOLEAN DEFAULT true,
        sort_order INTEGER DEFAULT 0,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("product_share_links", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS product_share_links (
        id SERIAL PRIMARY KEY,
        token VARCHAR(64) NOT NULL UNIQUE,
        product_id INTEGER NOT NULL,
        device_id INTEGER NOT NULL,
        created_by INTEGER,
        expires_at TIMESTAMP,
        revoked_at TIMESTAMP,
        view_count INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("stock_transfers", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS stock_transfers (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL,
        from_device_id INTEGER NOT NULL,
        to_device_id INTEGER NOT NULL,
        status VARCHAR(30) NOT NULL DEFAULT 'completed',
        total_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
        payment_status VARCHAR(30) NOT NULL DEFAULT 'unpaid',
        payment_method VARCHAR(50),
        paid_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
        payment_notes TEXT,
        transfer_date TIMESTAMP DEFAULT NOW(),
        notes TEXT,
        created_by INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        cancelled_at TIMESTAMP,
        cancelled_by INTEGER,
        rejection_reason TEXT,
        approved_by INTEGER,
        approved_at TIMESTAMP,
        rejected_by INTEGER,
        rejected_at TIMESTAMP
      )
    `
    await sql`ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS approval_status VARCHAR(30) DEFAULT 'pending_approval'`
    await sql`ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS approved_by INTEGER`
    await sql`ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS approved_at TIMESTAMP`
    await sql`ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS rejected_by INTEGER`
    await sql`ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMP`
    await sql`ALTER TABLE stock_transfers ADD COLUMN IF NOT EXISTS rejection_reason TEXT`
  })

  await run("stock_transfer_items", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS stock_transfer_items (
        id SERIAL PRIMARY KEY,
        transfer_id INTEGER NOT NULL,
        product_id INTEGER NOT NULL,
        quantity INTEGER NOT NULL,
        unit_cost DECIMAL(12,2) NOT NULL DEFAULT 0,
        total_cost DECIMAL(12,2) NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("financial_transactions", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS financial_transactions (
        id SERIAL PRIMARY KEY,
        transaction_date TIMESTAMP NOT NULL DEFAULT NOW(),
        transaction_type VARCHAR(50) NOT NULL,
        transaction_name VARCHAR(255),
        category_name VARCHAR(255),
        reference_type VARCHAR(50),
        reference_id INTEGER,
        amount DECIMAL(12,2) NOT NULL DEFAULT 0,
        received_amount DECIMAL(12,2) DEFAULT 0,
        cost_amount DECIMAL(12,2) DEFAULT 0,
        debit_amount DECIMAL(12,2) DEFAULT 0,
        credit_amount DECIMAL(12,2) DEFAULT 0,
        status VARCHAR(50),
        payment_method VARCHAR(50),
        description TEXT,
        notes TEXT,
        device_id INTEGER NOT NULL,
        company_id INTEGER DEFAULT 1,
        created_by INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("petty_cash", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS petty_cash (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL,
        device_id INTEGER,
        transaction_date TIMESTAMP NOT NULL DEFAULT NOW(),
        amount DECIMAL(10, 2) NOT NULL,
        operation_type VARCHAR(50) NOT NULL,
        description TEXT,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("expense_categories", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS expense_categories (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL,
        device_id INTEGER,
        name VARCHAR(255) NOT NULL,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("budgets", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS budgets (
        id SERIAL PRIMARY KEY,
        company_id INTEGER,
        device_id INTEGER,
        category_id VARCHAR(255),
        category_name VARCHAR(255) NOT NULL,
        amount DECIMAL(10, 2) NOT NULL,
        period VARCHAR(50) NOT NULL,
        start_date TIMESTAMP NOT NULL DEFAULT NOW(),
        end_date TIMESTAMP,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("product_variants", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS product_variants (
        id SERIAL PRIMARY KEY,
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL,
        sku VARCHAR(100),
        barcode VARCHAR(255),
        color VARCHAR(255),
        size VARCHAR(255),
        price DECIMAL(10,2) NOT NULL,
        wholesale_price DECIMAL(10,2) DEFAULT 0,
        msp DECIMAL(10,2) DEFAULT 0,
        image_url TEXT,
        image_urls JSONB DEFAULT '[]'::jsonb,
        attributes JSONB DEFAULT '[]'::jsonb,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        length VARCHAR(100),
        height VARCHAR(100),
        minimum_stock INTEGER DEFAULT 0,
        cost_price DECIMAL(12,2) DEFAULT 0,
        mrp DECIMAL(12,2) DEFAULT 0,
        shelf VARCHAR(255),
        status VARCHAR(50) DEFAULT 'active'
      )
    `
  })

  await run("product_batches", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS product_batches (
        id SERIAL PRIMARY KEY,
        product_variant_id INTEGER NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
        batch_no VARCHAR(100) NOT NULL,
        manufacture_date TIMESTAMP,
        expiry_date TIMESTAMP,
        cost_price DECIMAL(10,2) NOT NULL,
        selling_price DECIMAL(10,2) NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        purchase_id INTEGER,
        purchase_item_id INTEGER,
        supplier_id INTEGER,
        quantity_purchased INTEGER DEFAULT 0,
        remaining_quantity INTEGER DEFAULT 0,
        status VARCHAR(50) DEFAULT 'active',
        product_id INTEGER
      )
    `
  })

  await run("product_batch_device_stock", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS product_batch_device_stock (
        id SERIAL PRIMARY KEY,
        batch_id INTEGER NOT NULL REFERENCES product_batches(id) ON DELETE CASCADE,
        device_id INTEGER NOT NULL,
        stock INTEGER DEFAULT 0 NOT NULL,
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(batch_id, device_id)
      )
    `
  })

  // Ensure the unique constraint exists on the live table (idempotent migration)
  await runSafe("product_batch_device_stock_unique_constraint", async () => {
    await sql`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'product_batch_device_stock_batch_id_device_id_key'
            AND conrelid = 'product_batch_device_stock'::regclass
        ) THEN
          ALTER TABLE product_batch_device_stock
          ADD CONSTRAINT product_batch_device_stock_batch_id_device_id_key
          UNIQUE (batch_id, device_id);
        END IF;
      END;
      $$
    `
  })

  await run("sale_batch_allocations", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS sale_batch_allocations (
        id SERIAL PRIMARY KEY,
        sale_item_id INTEGER REFERENCES sale_items(id) ON DELETE CASCADE,
        batch_id INTEGER REFERENCES product_batches(id),
        quantity INTEGER NOT NULL,
        cost_price DECIMAL(10,2) NOT NULL,
        selling_price DECIMAL(10,2) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `
  })

  await run("return_requests", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS return_requests (
        id SERIAL PRIMARY KEY,
        ecommerce_return_request_id VARCHAR(255) UNIQUE NOT NULL,
        order_id INTEGER,
        order_number VARCHAR(255),
        user_id TEXT,
        customer_name VARCHAR(255),
        customer_email VARCHAR(255),
        customer_phone VARCHAR(255),
        customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
        sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL,
        status VARCHAR(50) NOT NULL DEFAULT 'pending',
        reason TEXT,
        notes TEXT,
        images JSONB DEFAULT '[]'::jsonb,
        items JSONB DEFAULT '[]'::jsonb,
        accounting_sync_status VARCHAR(50) DEFAULT 'pending',
        requested_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        reviewed_at TIMESTAMP,
        reviewed_by INTEGER REFERENCES staff(id) ON DELETE SET NULL,
        rejection_reason TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `
  })

  await run("return_request_items", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS return_request_items (
        id SERIAL PRIMARY KEY,
        return_request_id INTEGER NOT NULL REFERENCES return_requests(id) ON DELETE CASCADE,
        order_item_id INTEGER,
        product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
        product_variant_id INTEGER REFERENCES product_variants(id) ON DELETE SET NULL,
        product_name VARCHAR(255),
        quantity INTEGER NOT NULL DEFAULT 1,
        price DECIMAL(12,2) DEFAULT 0,
        reason TEXT,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `
  })

  await run("ecommerce_return_requests", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS ecommerce_return_requests (
        id SERIAL PRIMARY KEY,
        ecommerce_return_request_id VARCHAR(255) UNIQUE NOT NULL,
        ecommerce_order_id VARCHAR(255) NOT NULL,
        sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL,
        customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
        status VARCHAR(50) NOT NULL DEFAULT 'pending',
        reason TEXT,
        notes TEXT,
        images JSONB DEFAULT '[]'::jsonb,
        requested_at TIMESTAMP,
        synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        reviewed_at TIMESTAMP,
        reviewed_by INTEGER REFERENCES staff(id) ON DELETE SET NULL,
        rejection_reason TEXT,
        sync_status VARCHAR(50) DEFAULT 'synced',
        sync_error TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `
  })

  await run("ecommerce_return_request_items", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS ecommerce_return_request_items (
        id SERIAL PRIMARY KEY,
        return_request_id INTEGER NOT NULL REFERENCES ecommerce_return_requests(id) ON DELETE CASCADE,
        sale_item_id INTEGER REFERENCES sale_items(id) ON DELETE SET NULL,
        product_id INTEGER REFERENCES products(id),
        product_variant_id INTEGER REFERENCES product_variants(id),
        quantity INTEGER NOT NULL,
        reason TEXT,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `
  })

  await run("ecommerce_return_audit_logs", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS ecommerce_return_audit_logs (
        id SERIAL PRIMARY KEY,
        return_request_id INTEGER NOT NULL REFERENCES ecommerce_return_requests(id) ON DELETE CASCADE,
        previous_status VARCHAR(50),
        new_status VARCHAR(50) NOT NULL,
        action_by INTEGER REFERENCES staff(id) ON DELETE SET NULL,
        action_by_name VARCHAR(255),
        rejection_reason TEXT,
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `
  })

  await run("transaction_payments", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS transaction_payments (
        id SERIAL PRIMARY KEY,
        sale_id INTEGER REFERENCES sales(id) ON DELETE CASCADE,
        purchase_id INTEGER REFERENCES purchases(id) ON DELETE CASCADE,
        payment_method VARCHAR(50) NOT NULL,
        amount DECIMAL(12,2) NOT NULL,
        reference_number VARCHAR(255),
        payment_date TIMESTAMP DEFAULT NOW(),
        notes TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("sale_returns", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS sale_returns (
        id SERIAL PRIMARY KEY,
        sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        device_id INTEGER,
        customer_id INTEGER,
        return_number VARCHAR(50) NOT NULL,
        calculated_return_value DECIMAL(12,2) NOT NULL DEFAULT 0,
        refund_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
        refund_payment_method VARCHAR(50) DEFAULT 'Cash',
        reason TEXT,
        status VARCHAR(50) DEFAULT 'Completed',
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("sale_return_items", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS sale_return_items (
        id SERIAL PRIMARY KEY,
        sale_return_id INTEGER NOT NULL REFERENCES sale_returns(id) ON DELETE CASCADE,
        sale_id INTEGER NOT NULL,
        sale_item_id INTEGER NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL,
        product_variant_id INTEGER,
        batch_id INTEGER,
        returned_quantity INTEGER NOT NULL,
        unit_price DECIMAL(10,2) NOT NULL,
        unit_cost DECIMAL(12,2) DEFAULT 0,
        calculated_value DECIMAL(12,2) NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("purchase_returns", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS purchase_returns (
        id SERIAL PRIMARY KEY,
        purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
        device_id INTEGER,
        supplier_id INTEGER,
        supplier_name VARCHAR(255),
        return_number VARCHAR(50) NOT NULL,
        calculated_return_value DECIMAL(12,2) NOT NULL DEFAULT 0,
        refund_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
        refund_payment_method VARCHAR(50) DEFAULT 'Cash',
        reason TEXT,
        status VARCHAR(50) DEFAULT 'Completed',
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("purchase_return_items", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS purchase_return_items (
        id SERIAL PRIMARY KEY,
        purchase_return_id INTEGER NOT NULL REFERENCES purchase_returns(id) ON DELETE CASCADE,
        purchase_id INTEGER NOT NULL,
        purchase_item_id INTEGER NOT NULL REFERENCES purchase_items(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL,
        product_variant_id INTEGER,
        batch_id INTEGER,
        returned_quantity INTEGER NOT NULL,
        unit_price DECIMAL(10,2) NOT NULL,
        tax_percentage DECIMAL(5,2) DEFAULT 0,
        tax_amount DECIMAL(10,2) DEFAULT 0,
        calculated_value DECIMAL(12,2) NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("replacement_shipments", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS replacement_shipments (
        id SERIAL PRIMARY KEY,
        replacement_number VARCHAR(50) UNIQUE NOT NULL,
        sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
        device_id INTEGER,
        reason VARCHAR(100) NOT NULL,
        status VARCHAR(50) DEFAULT 'Pending',
        fulfillment_type VARCHAR(20) DEFAULT 'ship',
        courier_partner_id INTEGER,
        courier_service_id INTEGER,
        courier_service_name VARCHAR(255),
        tracking_id VARCHAR(255),
        shipping_date TIMESTAMP,
        shipped_at TIMESTAMP,
        delivered_at TIMESTAMP,
        shipping_address TEXT,
        shipping_city VARCHAR(255),
        shipping_street TEXT,
        shipping_landmark VARCHAR(255),
        shipping_address_type VARCHAR(50),
        shipping_pincode VARCHAR(20),
        notes TEXT,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("replacement_shipment_items", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS replacement_shipment_items (
        id SERIAL PRIMARY KEY,
        replacement_shipment_id INTEGER NOT NULL REFERENCES replacement_shipments(id) ON DELETE CASCADE,
        sale_item_id INTEGER REFERENCES sale_items(id) ON DELETE SET NULL,
        product_id INTEGER NOT NULL,
        product_variant_id INTEGER,
        batch_id INTEGER,
        quantity INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  })

  await run("crm_agencies", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS crm_agencies (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id),
        device_id INTEGER REFERENCES devices(id),
        name VARCHAR(255) NOT NULL,
        code VARCHAR(100),
        status VARCHAR(50) DEFAULT 'active',
        api_key_hash TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
    await sql`
      INSERT INTO crm_agencies (company_id, name, code, status, api_key_hash)
      SELECT id, 'Direct / In-Store Manual Entry', 'MANUAL', 'active', NULL
      FROM companies
      WHERE id NOT IN (SELECT company_id FROM crm_agencies WHERE code = 'MANUAL')
      ON CONFLICT DO NOTHING
    `
  })

  await run("crm_leads", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS crm_leads (
        id SERIAL PRIMARY KEY,
        lead_number VARCHAR(100),
        agency_id INTEGER NOT NULL REFERENCES crm_agencies(id),
        company_id INTEGER NOT NULL REFERENCES companies(id),
        device_id INTEGER REFERENCES devices(id),
        external_lead_id VARCHAR(255) NOT NULL,
        name VARCHAR(255) NOT NULL,
        phone VARCHAR(50),
        email VARCHAR(255),
        source VARCHAR(100),
        campaign VARCHAR(255),
        ad_name VARCHAR(255),
        message TEXT,
        status VARCHAR(50) DEFAULT 'New',
        notes TEXT,
        assigned_to INTEGER REFERENCES staff(id),
        converted_customer_id INTEGER REFERENCES customers(id),
        converted_sale_id INTEGER REFERENCES sales(id),
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        converted_at TIMESTAMP,
        next_follow_up_at TIMESTAMP,
        vehicle VARCHAR(255),
        year VARCHAR(50)
      )
    `
    await sql`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'crm_leads_agency_id_external_lead_id_key'
            AND conrelid = 'crm_leads'::regclass
        ) THEN
          ALTER TABLE crm_leads
          ADD CONSTRAINT crm_leads_agency_id_external_lead_id_key
          UNIQUE (agency_id, external_lead_id);
        END IF;
      END;
      $$
    `
  })

  // Standalone capital ledger: intentionally separate from financial_transactions so it can never
  // feed sales, expense, profit, balance, receivable or payable totals.
  await run("capital_transactions", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS capital_transactions (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id),
        device_id INTEGER NOT NULL REFERENCES devices(id),
        transaction_type VARCHAR(3) NOT NULL CHECK (transaction_type IN ('IN', 'OUT')),
        amount DECIMAL(14,2) NOT NULL CHECK (amount > 0),
        description TEXT,
        payment_method VARCHAR(50),
        transaction_date TIMESTAMP NOT NULL DEFAULT NOW(),
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_capital_transactions_device_date ON capital_transactions(device_id, transaction_date)`
    await sql`CREATE INDEX IF NOT EXISTS idx_capital_transactions_company ON capital_transactions(company_id)`
  })

  await run("crm_lead_products", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS crm_lead_products (
        id SERIAL PRIMARY KEY,
        lead_id INTEGER NOT NULL REFERENCES crm_leads(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        product_variant_id INTEGER REFERENCES product_variants(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_lead_products_lead_product_variant
      ON crm_lead_products (lead_id, product_id, COALESCE(product_variant_id, 0))
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_crm_lead_products_lead ON crm_lead_products(lead_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_crm_lead_products_product ON crm_lead_products(product_id)`
  })

  await run("crm_lead_follow_ups", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS crm_lead_follow_ups (
        id SERIAL PRIMARY KEY,
        lead_id INTEGER NOT NULL REFERENCES crm_leads(id) ON DELETE CASCADE,
        company_id INTEGER NOT NULL REFERENCES companies(id),
        device_id INTEGER REFERENCES devices(id),
        scheduled_at TIMESTAMP NOT NULL,
        status VARCHAR(30) NOT NULL DEFAULT 'scheduled',
        note TEXT,
        outcome_note TEXT,
        created_by INTEGER REFERENCES staff(id),
        completed_by INTEGER REFERENCES staff(id),
        completed_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_crm_lead_follow_ups_lead ON crm_lead_follow_ups(lead_id, scheduled_at)`
    await sql`CREATE INDEX IF NOT EXISTS idx_crm_lead_follow_ups_company_status ON crm_lead_follow_ups(company_id, status)`

    await sql`ALTER TABLE crm_lead_follow_ups ADD COLUMN IF NOT EXISTS reminder_sent BOOLEAN DEFAULT false`
    await sql`ALTER TABLE crm_lead_follow_ups ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMP`
    await sql`CREATE INDEX IF NOT EXISTS idx_crm_lead_follow_ups_due ON crm_lead_follow_ups(status, reminder_sent, scheduled_at)`

    // Backfill from existing leads with next_follow_up_at
    await sql`
      INSERT INTO crm_lead_follow_ups (lead_id, company_id, device_id, scheduled_at, status, note, created_by, created_at)
      SELECT 
        l.id, 
        l.company_id, 
        l.device_id, 
        l.next_follow_up_at, 
        'scheduled', 
        COALESCE(l.notes, 'Initial Follow-up'), 
        l.assigned_to, 
        COALESCE(l.updated_at, l.created_at, NOW())
      FROM crm_leads l
      WHERE l.next_follow_up_at IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM crm_lead_follow_ups fu WHERE fu.lead_id = l.id
        )
    `
  })

  await run("product_purchase_actions", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS product_purchase_actions (
        id SERIAL PRIMARY KEY,
        device_id INTEGER NOT NULL,
        row_key VARCHAR(100) NOT NULL,
        action VARCHAR(50) NOT NULL,
        action_order INTEGER DEFAULT 0,
        note TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(device_id, row_key)
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_ppa_device_key ON product_purchase_actions(device_id, row_key)`
  })

  await run("notifications", async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY,
        device_id INTEGER NOT NULL,
        company_id INTEGER,
        type VARCHAR(50) NOT NULL,
        title VARCHAR(255) NOT NULL,
        message TEXT,
        internal_note TEXT,
        data JSONB,
        status VARCHAR(20) DEFAULT 'unchecked',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        read_at TIMESTAMP WITH TIME ZONE,
        created_by_staff_id INTEGER,
        created_by_staff_name VARCHAR(255)
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_notifications_device_status ON notifications(device_id, status)`
    await sql`CREATE INDEX IF NOT EXISTS idx_notifications_device_created ON notifications(device_id, created_at DESC)`
  })

  await run("drop_sale_reviews", async () => {
    await sql`DROP TABLE IF EXISTS sale_reviews`
  })
}

async function upgradeLegacyColumns() {
  console.log("\n── Upgrading legacy databases ──\n")

  const columns: Array<[string, () => Promise<any>]> = [
    ["platform_settings.platform_name", () => sql`ALTER TABLE platform_settings ADD COLUMN IF NOT EXISTS platform_name TEXT`],
    ["platform_settings.admin_dashboard_pin_hash", () => sql`ALTER TABLE platform_settings ADD COLUMN IF NOT EXISTS admin_dashboard_pin_hash TEXT`],
    ["devices.currency", () => sql`ALTER TABLE devices ADD COLUMN IF NOT EXISTS currency VARCHAR(10) DEFAULT 'QAR'`],
    ["devices.logo_url", () => sql`ALTER TABLE devices ADD COLUMN IF NOT EXISTS logo_url TEXT`],
    ["devices.staff_pages", () => sql`ALTER TABLE devices ADD COLUMN IF NOT EXISTS staff_pages TEXT`],
    ["devices.admin_pages", () => sql`ALTER TABLE devices ADD COLUMN IF NOT EXISTS admin_pages TEXT`],
    ["products.image_urls", () => sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS image_urls JSONB DEFAULT '[]'`],
    ["products.video_url", () => sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS video_url TEXT`],
    ["products.media_items", () => sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS media_items JSONB DEFAULT '[]'::jsonb`],
    ["products.media_items_backfill", () => sql`
      UPDATE products
      SET media_items = (
        SELECT COALESCE(jsonb_agg(item), '[]'::jsonb)
        FROM (
          SELECT jsonb_build_object('url', TRIM(img_url), 'type', 'image', 'priority', 1) AS item
          FROM (
            SELECT jsonb_array_elements_text(
              CASE
                WHEN jsonb_typeof(image_urls) = 'array' AND jsonb_array_length(image_urls) > 0 THEN image_urls
                WHEN image_url IS NOT NULL AND TRIM(image_url) != '' THEN jsonb_build_array(TRIM(image_url))
                ELSE '[]'::jsonb
              END
            ) AS img_url
          ) imgs
          WHERE TRIM(img_url) != ''
          UNION ALL
          SELECT jsonb_build_object('url', TRIM(video_url), 'type', 'video', 'priority', 1) AS item
          WHERE video_url IS NOT NULL AND TRIM(video_url) != ''
        ) combined
      )
      WHERE (media_items IS NULL OR media_items = '[]'::jsonb)
        AND (
          (jsonb_typeof(image_urls) = 'array' AND jsonb_array_length(image_urls) > 0)
          OR (image_url IS NOT NULL AND TRIM(image_url) != '')
          OR (video_url IS NOT NULL AND TRIM(video_url) != '')
        )
    `],
    ["return_requests.images", () => sql`ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS images JSONB DEFAULT '[]'::jsonb`],
    ["return_requests.items", () => sql`ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS items JSONB DEFAULT '[]'::jsonb`],
    ["return_requests.customer_id", () => sql`ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL`],
    ["return_requests.sale_id", () => sql`ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL`],
    ["return_requests.requested_at", () => sql`ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS requested_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`],
    ["return_requests.reviewed_at", () => sql`ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP`],
    ["return_requests.reviewed_by", () => sql`ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS reviewed_by INTEGER REFERENCES staff(id) ON DELETE SET NULL`],
    ["return_requests.rejection_reason", () => sql`ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS rejection_reason TEXT`],
    ["return_requests.stock_restored", () => sql`ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS stock_restored BOOLEAN DEFAULT false`],
    ["return_request_items.sale_item_id", () => sql`ALTER TABLE return_request_items ADD COLUMN IF NOT EXISTS sale_item_id INTEGER REFERENCES sale_items(id) ON DELETE SET NULL`],
    ["product_reviews.media_urls", () => sql`ALTER TABLE product_reviews ADD COLUMN IF NOT EXISTS media_urls JSONB DEFAULT '[]'::jsonb`],
    ["product_reviews.sale_id", () => sql`ALTER TABLE product_reviews ADD COLUMN IF NOT EXISTS sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL`],
    ["product_reviews.order_id_nullable", () => sql`ALTER TABLE product_reviews ALTER COLUMN order_id DROP NOT NULL`],
    ["products.amazon_status", () => sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS amazon_status VARCHAR(20) DEFAULT 'not_listed'`],
    ["products.flipkart_status", () => sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS flipkart_status VARCHAR(20) DEFAULT 'not_listed'`],
    ["products.meesho_status", () => sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS meesho_status VARCHAR(20) DEFAULT 'not_listed'`],
    ["products.own_ecom_status", () => sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS own_ecom_status VARCHAR(20) DEFAULT 'active'`],
    ["products.own_ecom_status_default", () => sql`ALTER TABLE products ALTER COLUMN own_ecom_status SET DEFAULT 'active'`],
    ["products.own_ecom_status_backfill", () => sql`UPDATE products SET own_ecom_status = 'active' WHERE own_ecom_status IS NULL OR own_ecom_status = 'not_listed'`],
    ["products.trending", () => sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS trending BOOLEAN DEFAULT false`],
    ["products.has_variants", () => sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS has_variants BOOLEAN DEFAULT false NOT NULL`],
    ["products.is_batch_managed", () => sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS is_batch_managed BOOLEAN DEFAULT false NOT NULL`],
    ["products.mrp", () => sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS mrp DECIMAL(12, 2) DEFAULT 0`],
    ["products.deleted_at", () => sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL`],
    ["products.deleted_at_idx", () => sql`CREATE INDEX IF NOT EXISTS idx_products_active ON products (id) WHERE deleted_at IS NULL`],
    ["products.mrp_backfill", () => sql`
      UPDATE products p
      SET mrp = pv.mrp
      FROM (
        SELECT DISTINCT ON (product_id) product_id, mrp
        FROM product_variants
        ORDER BY product_id, id ASC
      ) pv
      WHERE p.id = pv.product_id AND (p.mrp IS NULL OR p.mrp = 0)
    `],
    ["product_stock_history.device_id", () => sql`ALTER TABLE product_stock_history ADD COLUMN IF NOT EXISTS device_id INTEGER`],
    ["product_stock_history.product_variant_id", () => sql`ALTER TABLE product_stock_history ADD COLUMN IF NOT EXISTS product_variant_id INTEGER`],
    ["product_stock_history.batch_id", () => sql`ALTER TABLE product_stock_history ADD COLUMN IF NOT EXISTS batch_id INTEGER`],
    ["sales.device_id", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS device_id INTEGER`],
    ["sales.received_amount", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS received_amount DECIMAL(12,2) DEFAULT 0`],
    ["sales.staff_id", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS staff_id INTEGER`],
    ["sales.advance_amount", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS advance_amount DECIMAL(12,2) DEFAULT 0`],
    ["sales.balance_amount", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS balance_amount DECIMAL(12,2) DEFAULT 0`],
    ["sales.payment_status", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS payment_status VARCHAR(50) DEFAULT 'Pending'`],
    ["sales.sale_type", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS sale_type VARCHAR(20) DEFAULT 'product'`],
    ["sales.payment_method", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS payment_method VARCHAR(50)`],
    ["sales.discount", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS discount DECIMAL(12,2) DEFAULT 0`],
    ["sales.total_cost", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS total_cost DECIMAL(12,2) DEFAULT 0`],
    ["sales.updated_at", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW()`],
    ["sales.fulfillment_type", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS fulfillment_type VARCHAR(20) DEFAULT 'pickup'`],
    ["sales.delivery_status", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(50)`],
    ["sales.courier_service_id", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS courier_service_id INTEGER`],
    ["sales.courier_service_name", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS courier_service_name VARCHAR(255)`],
    ["sales.tracking_id", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS tracking_id VARCHAR(255)`],
    ["sales.shipping_address", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS shipping_address TEXT`],
    ["sales.weight_kg", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS weight_kg DECIMAL(10,3)`],
    ["sales.length_cm", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS length_cm DECIMAL(10,2)`],
    ["sales.width_cm", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS width_cm DECIMAL(10,2)`],
    ["sales.height_cm", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS height_cm DECIMAL(10,2)`],
    ["sales.courier_paid_extra", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS courier_paid_extra DECIMAL(12,2) DEFAULT 0`],
    ["sales.expense_courier", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS expense_courier DECIMAL(12,2) DEFAULT 0`],
    ["sales.expense_packing", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS expense_packing DECIMAL(12,2) DEFAULT 0`],
    ["purchase_items.tax_percentage", () => sql`ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS tax_percentage DECIMAL(5,2) DEFAULT 0`],
    ["purchase_items.tax_amount", () => sql`ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS tax_amount DECIMAL(10,2) DEFAULT 0`],
    ["purchase_items.line_total", () => sql`ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS line_total DECIMAL(10,2) DEFAULT 0`],
    ["purchase_items.product_variant_id", () => sql`ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS product_variant_id INTEGER`],
    ["purchase_items.batch_id", () => sql`ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS batch_id INTEGER`],
    ["sales.shipped_at", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS shipped_at TIMESTAMP`],
    ["sales.delivered_at", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMP`],
    ["sales.shipping_date", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS shipping_date TIMESTAMP`],
    ["sales.shipping_notes", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS shipping_notes TEXT`],
    ["sales.packaging_type_id", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS packaging_type_id INTEGER`],
    ["sales.packaging_type_name", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS packaging_type_name VARCHAR(255)`],
    ["sale_items.cost", () => sql`ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS cost DECIMAL(12,2) DEFAULT 0`],
    ["sale_items.notes", () => sql`ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS notes TEXT`],
    ["sale_items.product_variant_id", () => sql`ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS product_variant_id INTEGER`],
    ["sale_items.batch_id", () => sql`ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS batch_id INTEGER`],
    ["sale_items.returned_quantity", () => sql`ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS returned_quantity INTEGER DEFAULT 0`],
    ["purchases.device_id", () => sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS device_id INTEGER`],
    ["purchases.payment_method", () => sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS payment_method VARCHAR(50)`],
    ["purchases.purchase_status", () => sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS purchase_status VARCHAR(50) DEFAULT 'Delivered'`],
    ["purchases.invoice_number", () => sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS invoice_number VARCHAR(255)`],
    ["purchases.supplier_invoice_number", () => sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS supplier_invoice_number VARCHAR(255)`],
    ["purchases.notes", () => sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS notes TEXT`],
    ["purchases.received_amount", () => sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS received_amount DECIMAL(12,2) DEFAULT 0`],
    ["purchases.created_at", () => sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW()`],
    ["purchases.updated_at", () => sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW()`],
    ["purchases.courier_charge", () => sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS courier_charge DECIMAL(12,2) DEFAULT 0`],
    ["purchases.discount", () => sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS discount DECIMAL(12,2) DEFAULT 0`],
    ["purchase_items.courier_charge", () => sql`ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS courier_charge DECIMAL(12,2) DEFAULT 0`],
    ["purchase_items.discount", () => sql`ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS discount DECIMAL(12,2) DEFAULT 0`],
    ["purchase_items.unit_cost", () => sql`ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS unit_cost DECIMAL(12,2) DEFAULT 0`],
    ["purchase_items.returned_quantity", () => sql`ALTER TABLE purchase_items ADD COLUMN IF NOT EXISTS returned_quantity INTEGER DEFAULT 0`],
    ["purchases.courier_charge_percentage", () => sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS courier_charge_percentage DECIMAL(5,2) DEFAULT 0`],
    ["purchases.purchase_type", () => sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS purchase_type VARCHAR(50) DEFAULT 'Stock'`],
    ["devices.default_courier_charge_pct", () => sql`ALTER TABLE devices ADD COLUMN IF NOT EXISTS default_courier_charge_pct DECIMAL(5,2) DEFAULT 0`],
    ["staff.staff_password_hash", () => sql`ALTER TABLE staff ADD COLUMN IF NOT EXISTS staff_password_hash TEXT`],
    ["staff.role", () => sql`ALTER TABLE staff ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'staff'`],
    ["staff.restricted_pages", () => sql`ALTER TABLE staff ADD COLUMN IF NOT EXISTS restricted_pages JSONB DEFAULT '[]'::jsonb`],
    ["staff.restricted_values", () => sql`ALTER TABLE staff ADD COLUMN IF NOT EXISTS restricted_values JSONB DEFAULT '[]'::jsonb`],
    ["financial_transactions.transaction_name", () => sql`ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS transaction_name VARCHAR(255)`],
    ["financial_transactions.category_name", () => sql`ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS category_name VARCHAR(255)`],
    ["financial_transactions.reference_type", () => sql`ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS reference_type VARCHAR(50)`],
    ["financial_transactions.reference_id", () => sql`ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS reference_id INTEGER`],
    ["financial_transactions.received_amount", () => sql`ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS received_amount DECIMAL(12,2) DEFAULT 0`],
    ["financial_transactions.cost_amount", () => sql`ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS cost_amount DECIMAL(12,2) DEFAULT 0`],
    ["financial_transactions.debit_amount", () => sql`ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS debit_amount DECIMAL(12,2) DEFAULT 0`],
    ["financial_transactions.credit_amount", () => sql`ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS credit_amount DECIMAL(12,2) DEFAULT 0`],
    ["financial_transactions.status", () => sql`ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS status VARCHAR(50)`],
    ["financial_transactions.payment_method", () => sql`ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS payment_method VARCHAR(50)`],
    ["financial_transactions.notes", () => sql`ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS notes TEXT`],
    ["financial_transactions.device_id", () => sql`ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS device_id INTEGER`],
    ["budgets.device_id", () => sql`ALTER TABLE budgets ADD COLUMN IF NOT EXISTS device_id INTEGER`],
    ["expense_categories.device_id", () => sql`ALTER TABLE expense_categories ADD COLUMN IF NOT EXISTS device_id INTEGER`],
    ["petty_cash.device_id", () => sql`ALTER TABLE petty_cash ADD COLUMN IF NOT EXISTS device_id INTEGER`],
    ["sales.customer_name_override", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS customer_name_override VARCHAR(255)`],
    ["sales.customer_phone_override", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS customer_phone_override VARCHAR(50)`],
    ["sales.customer_address", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS customer_address TEXT`],
    ["sales.shipping_city", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS shipping_city VARCHAR(255)`],
    ["sales.shipping_street", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS shipping_street TEXT`],
    ["sales.shipping_landmark", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS shipping_landmark VARCHAR(255)`],
    ["sales.shipping_address_type", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS shipping_address_type VARCHAR(50)`],
    ["sales.shipping_pincode", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS shipping_pincode VARCHAR(20)`],
    ["customers.city", () => sql`ALTER TABLE customers ADD COLUMN IF NOT EXISTS city VARCHAR(255)`],
    ["customers.street", () => sql`ALTER TABLE customers ADD COLUMN IF NOT EXISTS street TEXT`],
    ["customers.landmark", () => sql`ALTER TABLE customers ADD COLUMN IF NOT EXISTS landmark VARCHAR(255)`],
    ["customers.address_type", () => sql`ALTER TABLE customers ADD COLUMN IF NOT EXISTS address_type VARCHAR(50)`],
    ["customers.pincode", () => sql`ALTER TABLE customers ADD COLUMN IF NOT EXISTS pincode VARCHAR(20)`],
    ["customers.district", () => sql`ALTER TABLE customers ADD COLUMN IF NOT EXISTS district VARCHAR(255)`],
    ["customers.state", () => sql`ALTER TABLE customers ADD COLUMN IF NOT EXISTS state VARCHAR(255)`],
    ["sales.shipping_district", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS shipping_district VARCHAR(255)`],
    ["sales.shipping_state", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS shipping_state VARCHAR(255)`],
    ["sales.source", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS source VARCHAR(50) DEFAULT 'POS'`],
    ["sales.external_order_id", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS external_order_id VARCHAR(100)`],
    ["sales.ecommerce_customer_id", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS ecommerce_customer_id VARCHAR(100)`],
    ["sales.sync_status", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS sync_status VARCHAR(50) DEFAULT 'SYNCED'`],
    ["sales.synced_at", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS synced_at TIMESTAMP DEFAULT NOW()`],
    ["sales.sync_attempts", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS sync_attempts INTEGER DEFAULT 1`],
    ["sales.last_sync_error", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS last_sync_error TEXT`],
    ["sales.tracking_token", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS tracking_token VARCHAR(255)`],
    ["sales.tracking_cache_payload", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS tracking_cache_payload JSONB`],
    ["sales.tracking_last_polled_at", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS tracking_last_polled_at TIMESTAMP`],
    ["sales.is_tracking_frozen", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS is_tracking_frozen BOOLEAN DEFAULT false`],
    ["sales.is_pos_updated", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS is_pos_updated BOOLEAN DEFAULT false`],
    ["sales.is_ready_to_ship", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS is_ready_to_ship BOOLEAN DEFAULT false`],
    ["sales.ready_to_ship_at", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS ready_to_ship_at TIMESTAMP`],
    ["sales.type_of_sale", () => sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS type_of_sale VARCHAR(50) DEFAULT 'walk in'`],
    ["orders.sync_status", () => sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS sync_status VARCHAR(50) DEFAULT 'PENDING'`],
    ["orders.synced_at", () => sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS synced_at TIMESTAMP`],
    ["orders.synced_sale_id", () => sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS synced_sale_id INTEGER`],
    ["crm_leads.vehicle", () => sql`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS vehicle VARCHAR(255)`],
    ["crm_leads.year", () => sql`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS year VARCHAR(50)`],
  ]

  for (const [label, fn] of columns) {
    await runSafe(label, fn)
  }

  await runSafe("sales.is_ready_to_ship backfill for Direct orders", async () => {
    await sql`
      UPDATE sales
      SET is_ready_to_ship = true,
          ready_to_ship_at = COALESCE(ready_to_ship_at, NOW())
      WHERE LOWER(TRIM(COALESCE(delivery_status, ''))) = 'direct'
        AND (is_ready_to_ship IS NOT TRUE)
    `
  })

  await runSafe("purchases.created_at from purchase_date", async () => {
    await sql`
      UPDATE purchases
      SET created_at = purchase_date
      WHERE created_at IS NULL AND purchase_date IS NOT NULL
    `
  })

  await runSafe("purchases.updated_at from purchase_date", async () => {
    await sql`
      UPDATE purchases
      SET updated_at = COALESCE(purchase_date, created_at, NOW())
      WHERE updated_at IS NULL
    `
  })

  await runSafe("purchases.purchase_type backfill", async () => {
    await sql`
      UPDATE purchases
      SET purchase_type = 'Stock'
      WHERE purchase_type IS NULL
    `
  })

  await runSafe("devices.logo_url from companies.logo_url", async () => {
    await sql`
      UPDATE devices d
      SET logo_url = c.logo_url
      FROM companies c
      WHERE d.company_id = c.id
        AND c.logo_url IS NOT NULL
        AND TRIM(c.logo_url) <> ''
        AND (d.logo_url IS NULL OR TRIM(d.logo_url) = '')
    `
  })

  await runSafe("companies.logo_url drop", () => sql`ALTER TABLE companies DROP COLUMN IF EXISTS logo_url`)

  await runSafe("products.stock drop", () => sql`ALTER TABLE products DROP COLUMN IF EXISTS stock`)

  await runSafe("products.link legacy plain URLs", async () => {
    const rows = await sql`
      SELECT id, link
      FROM products
      WHERE link IS NOT NULL AND TRIM(link) <> ''
    `

    for (const row of rows as Array<{ id: number; link: string }>) {
      const migrated = migrateStoredProductLink(row.link)
      if (migrated && migrated !== row.link) {
        await sql`
          UPDATE products
          SET link = ${migrated}
          WHERE id = ${row.id}
        `
      }
    }
  })

  await runSafe("financial_transactions.cleanup_duplicate_salary_advance", () => sql`
    DELETE FROM financial_transactions ft1
    USING financial_transactions ft2
    WHERE ft1.reference_type = 'salary_advance'
      AND ft2.reference_type = 'salary_advance'
      AND ft1.reference_id = ft2.reference_id
      AND ft1.id > ft2.id
  `)

  await runSafe("financial_transactions.remove_unpaid_salary_advance_transactions", () => sql`
    DELETE FROM financial_transactions ft
    USING staff_requests sr
    WHERE ft.reference_type = 'salary_advance'
      AND ft.reference_id = sr.id
      AND sr.request_type = 'salary_advance'
      AND sr.status <> 'Paid'
  `)

  await runSafe("product_batches.adj_zero_cost_backfill", () => sql`
    UPDATE product_batches pb
    SET
      cost_price = COALESCE(
        NULLIF(pv.cost_price, 0),
        NULLIF(pv.wholesale_price, 0),
        NULLIF(p.wholesale_price, 0),
        0
      ),
      selling_price = COALESCE(
        NULLIF(pv.price, 0),
        NULLIF(pv.msp, 0),
        NULLIF(p.price, 0),
        0
      ),
      updated_at = NOW()
    FROM products p
    LEFT JOIN product_variants pv ON pv.id = pb.product_variant_id
    WHERE pb.product_id = p.id
      AND pb.batch_no LIKE 'ADJ-%'
      AND COALESCE(pb.cost_price, 0) = 0
  `)

  await runSafe("sale_batch_allocations.adj_zero_cost_backfill", () => sql`
    UPDATE sale_batch_allocations sba
    SET cost_price = pb.cost_price
    FROM product_batches pb
    WHERE pb.id = sba.batch_id
      AND pb.batch_no LIKE 'ADJ-%'
      AND COALESCE(sba.cost_price, 0) = 0
      AND pb.cost_price > 0
  `)
}

async function addForeignKeys() {
  console.log("\n── Adding foreign keys ──\n")

  const fks: Array<[string, () => Promise<any>]> = [
    ["sale_items_batch_id_fkey", () => sql`ALTER TABLE sale_items ADD CONSTRAINT sale_items_batch_id_fkey FOREIGN KEY (batch_id) REFERENCES product_batches(id) ON DELETE SET NULL`],
    ["sale_items_product_variant_id_fkey", () => sql`ALTER TABLE sale_items ADD CONSTRAINT sale_items_product_variant_id_fkey FOREIGN KEY (product_variant_id) REFERENCES product_variants(id) ON DELETE SET NULL`],
    ["product_stock_history_batch_id_fkey", () => sql`ALTER TABLE product_stock_history ADD CONSTRAINT product_stock_history_batch_id_fkey FOREIGN KEY (batch_id) REFERENCES product_batches(id) ON DELETE SET NULL`],
    ["product_stock_history_product_variant_id_fkey", () => sql`ALTER TABLE product_stock_history ADD CONSTRAINT product_stock_history_product_variant_id_fkey FOREIGN KEY (product_variant_id) REFERENCES product_variants(id) ON DELETE SET NULL`]
  ]

  for (const [label, fn] of fks) {
    await runSafe(label, fn)
  }
}

async function migrateManualEntryCategories() {
  console.log("\n── Migrating manual entry categories ──\n")

  const devices = (await sql`SELECT id FROM devices ORDER BY id ASC`) as Array<{
    id: number
  }>

  for (const device of devices) {
    const deviceId = Number(device.id)
    const userRows = (await sql`
      SELECT created_by
      FROM financial_transactions
      WHERE device_id = ${deviceId}
        AND created_by IS NOT NULL
      ORDER BY id ASC
      LIMIT 1
    `) as Array<{ created_by: number | null }>
    const userId = Number(userRows[0]?.created_by) || 1

    for (const category of DEFAULT_MANUAL_ENTRY_CATEGORIES) {
      await runSafe(`seed manual category ${category.name} for device ${deviceId}`, async () => {
        const existing = await sql`
          SELECT id
          FROM master_data
          WHERE device_id = ${deviceId}
            AND category = ${MANUAL_ENTRY_MASTER_CATEGORY}
            AND LOWER(name) = LOWER(${category.name})
          LIMIT 1
        `

        if (existing.length === 0) {
          await sql`
            INSERT INTO master_data (
              device_id,
              category,
              name,
              code,
              is_active,
              sort_order,
              created_by
            )
            VALUES (
              ${deviceId},
              ${MANUAL_ENTRY_MASTER_CATEGORY},
              ${category.name},
              ${category.code},
              true,
              ${category.sortOrder},
              ${userId}
            )
          `
        }
      })
    }

    const categoryRows = (await sql`
      SELECT id, name
      FROM master_data
      WHERE device_id = ${deviceId}
        AND category = ${MANUAL_ENTRY_MASTER_CATEGORY}
    `) as Array<{ id: number; name: string }>

    const categoryIdByName = new Map(
      categoryRows.map((row) => [row.name.toLowerCase(), Number(row.id)]),
    )

    const manualRows = (await sql`
      SELECT id, description, category_name
      FROM financial_transactions
      WHERE device_id = ${deviceId}
        AND (transaction_type = 'manual' OR reference_type = 'manual')
    `) as Array<{ id: number; description: string | null; category_name: string | null }>

    for (const row of manualRows) {
      const rawCategory =
        row.category_name?.trim() ||
        parseManualEntryCategoryFromDescription(row.description) ||
        "Other"
      const canonical = normalizeManualEntryCategory(rawCategory)
      const detail = parseManualEntryDetailFromDescription(row.description)
      const categoryId = categoryIdByName.get(canonical.toLowerCase()) || 0
      const description = buildManualEntryDescription(canonical, detail)

      await sql`
        UPDATE financial_transactions
        SET
          category_name = ${canonical},
          reference_id = ${categoryId},
          description = ${description},
          updated_at = NOW()
        WHERE id = ${row.id}
      `
    }
  }
}

async function dropLegacyTables() {
  console.log("\n── Dropping unused legacy tables ──\n")

  const legacyTables: Array<[string, () => Promise<any>]> = [
    ["service_items", () => sql`DROP TABLE IF EXISTS service_items CASCADE`],
    ["financial_ledger", () => sql`DROP TABLE IF EXISTS financial_ledger CASCADE`],
    ["payments", () => sql`DROP TABLE IF EXISTS payments CASCADE`],
    ["cogs_entries", () => sql`DROP TABLE IF EXISTS cogs_entries CASCADE`],
    ["accounts_receivable", () => sql`DROP TABLE IF EXISTS accounts_receivable CASCADE`],
    ["accounts_payable", () => sql`DROP TABLE IF EXISTS accounts_payable CASCADE`],
    ["income_categories", () => sql`DROP TABLE IF EXISTS income_categories CASCADE`],
    ["stock_history", () => sql`DROP TABLE IF EXISTS stock_history CASCADE`],
    ["return_request_images", () => sql`DROP TABLE IF EXISTS return_request_images CASCADE`],
    ["ecommerce_return_requests", () => sql`DROP TABLE IF EXISTS ecommerce_return_requests CASCADE`],
    ["ecommerce_return_request_items", () => sql`DROP TABLE IF EXISTS ecommerce_return_request_items CASCADE`],
    ["ecommerce_return_audit_logs", () => sql`DROP TABLE IF EXISTS ecommerce_return_audit_logs CASCADE`],
  ]

  for (const [label, fn] of legacyTables) {
    await runSafe(`drop ${label}`, fn)
  }
}

async function createIndexes() {
  console.log("\n── Creating indexes ──\n")

  const indexes: Array<[string, () => Promise<any>]> = [
    ["idx_ft_device_date", () => sql`CREATE INDEX IF NOT EXISTS idx_ft_device_date ON financial_transactions(device_id, transaction_date)`],
    ["idx_ft_ref", () => sql`CREATE INDEX IF NOT EXISTS idx_ft_ref ON financial_transactions(reference_type, reference_id)`],
    ["idx_services_device_id", () => sql`CREATE INDEX IF NOT EXISTS idx_services_device_id ON services(device_id)`],
    ["idx_services_active", () => sql`CREATE INDEX IF NOT EXISTS idx_services_active ON services(is_active)`],
    ["idx_services_category", () => sql`CREATE INDEX IF NOT EXISTS idx_services_category ON services(category)`],
    ["idx_staff_device_id", () => sql`CREATE INDEX IF NOT EXISTS idx_staff_device_id ON staff(device_id)`],
    ["idx_staff_active", () => sql`CREATE INDEX IF NOT EXISTS idx_staff_active ON staff(is_active)`],
    ["idx_staff_position", () => sql`CREATE INDEX IF NOT EXISTS idx_staff_position ON staff(position)`],
    ["idx_stock_transfers_from", () => sql`CREATE INDEX IF NOT EXISTS idx_stock_transfers_from ON stock_transfers(from_device_id)`],
    ["idx_stock_transfers_to", () => sql`CREATE INDEX IF NOT EXISTS idx_stock_transfers_to ON stock_transfers(to_device_id)`],
    ["idx_product_device_stock", () => sql`CREATE INDEX IF NOT EXISTS idx_product_device_stock ON product_device_stock(device_id, product_id)`],
    ["idx_product_batch_device_stock", () => sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_product_batch_device_stock_batch_device ON product_batch_device_stock(batch_id, device_id)`],
    ["idx_pbds_device_id", () => sql`CREATE INDEX IF NOT EXISTS idx_pbds_device_id ON product_batch_device_stock(device_id)`],
    ["idx_products_created_by", () => sql`CREATE INDEX IF NOT EXISTS idx_products_created_by ON products(created_by)`],
    ["idx_products_category_id", () => sql`CREATE INDEX IF NOT EXISTS idx_products_category_id ON products(category_id)`],
    ["idx_products_created_at", () => sql`CREATE INDEX IF NOT EXISTS idx_products_created_at ON products(created_at DESC)`],
    ["pg_trgm_extension", () => sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`],
    ["idx_products_name_trgm", () => sql`CREATE INDEX IF NOT EXISTS idx_products_name_trgm ON products USING gin (name gin_trgm_ops)`],
    ["idx_products_barcode_trgm", () => sql`CREATE INDEX IF NOT EXISTS idx_products_barcode_trgm ON products USING gin (barcode gin_trgm_ops)`],
    ["idx_products_company_name_trgm", () => sql`CREATE INDEX IF NOT EXISTS idx_products_company_name_trgm ON products USING gin (company_name gin_trgm_ops)`],
    ["idx_products_category_trgm", () => sql`CREATE INDEX IF NOT EXISTS idx_products_category_trgm ON products USING gin (category gin_trgm_ops)`],
    ["idx_product_variants_product_id", () => sql`CREATE INDEX IF NOT EXISTS idx_product_variants_product_id ON product_variants(product_id)`],
    ["idx_pv_name_trgm", () => sql`CREATE INDEX IF NOT EXISTS idx_pv_name_trgm ON product_variants USING gin (name gin_trgm_ops)`],
    ["idx_pv_sku_trgm", () => sql`CREATE INDEX IF NOT EXISTS idx_pv_sku_trgm ON product_variants USING gin (sku gin_trgm_ops)`],
    ["idx_pv_barcode_trgm", () => sql`CREATE INDEX IF NOT EXISTS idx_pv_barcode_trgm ON product_variants USING gin (barcode gin_trgm_ops)`],
    ["idx_product_batches_variant_id", () => sql`CREATE INDEX IF NOT EXISTS idx_product_batches_variant_id ON product_batches(product_variant_id)`],
    ["idx_pb_batch_no_trgm", () => sql`CREATE INDEX IF NOT EXISTS idx_pb_batch_no_trgm ON product_batches USING gin (batch_no gin_trgm_ops)`],
    ["idx_product_share_links_token", () => sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_product_share_links_token ON product_share_links(token)`],
    ["idx_product_share_links_product", () => sql`CREATE INDEX IF NOT EXISTS idx_product_share_links_product ON product_share_links(product_id, device_id)`],
    ["idx_tp_sale_id", () => sql`CREATE INDEX IF NOT EXISTS idx_tp_sale_id ON transaction_payments(sale_id)`],
    ["idx_tp_purchase_id", () => sql`CREATE INDEX IF NOT EXISTS idx_tp_purchase_id ON transaction_payments(purchase_id)`],
    ["idx_sales_device_date", () => sql`CREATE INDEX IF NOT EXISTS idx_sales_device_date ON sales(device_id, sale_date DESC)`],
    ["idx_sales_sale_type", () => sql`CREATE INDEX IF NOT EXISTS idx_sales_sale_type ON sales(sale_type)`],
    ["idx_sales_delivery_status", () => sql`CREATE INDEX IF NOT EXISTS idx_sales_delivery_status ON sales(delivery_status)`],
    ["idx_sales_payment_status", () => sql`CREATE INDEX IF NOT EXISTS idx_sales_payment_status ON sales(payment_status)`],
    ["idx_sales_customer_id", () => sql`CREATE INDEX IF NOT EXISTS idx_sales_customer_id ON sales(customer_id)`],
    ["idx_customer_addresses_customer_id", () => sql`CREATE INDEX IF NOT EXISTS idx_customer_addresses_customer_id ON customer_addresses(customer_id)`],
    ["idx_sale_items_sale_id", () => sql`CREATE INDEX IF NOT EXISTS idx_sale_items_sale_id ON sale_items(sale_id)`],
    ["idx_replacement_shipments_sale_id", () => sql`CREATE INDEX IF NOT EXISTS idx_replacement_shipments_sale_id ON replacement_shipments(sale_id)`],
    ["idx_replacement_shipments_courier", () => sql`CREATE INDEX IF NOT EXISTS idx_replacement_shipments_courier ON replacement_shipments(courier_partner_id)`],
    ["idx_replacement_shipment_items_rs_id", () => sql`CREATE INDEX IF NOT EXISTS idx_replacement_shipment_items_rs_id ON replacement_shipment_items(replacement_shipment_id)`],
    ["idx_sales_courier_partner_id", () => sql`CREATE INDEX IF NOT EXISTS idx_sales_courier_partner_id ON sales(courier_partner_id)`],
    ["idx_sales_courier_service_id", () => sql`CREATE INDEX IF NOT EXISTS idx_sales_courier_service_id ON sales(courier_service_id)`],
    ["idx_sales_tracking_id", () => sql`CREATE INDEX IF NOT EXISTS idx_sales_tracking_id ON sales(tracking_id)`],
    ["idx_sales_tracking_token", () => sql`CREATE INDEX IF NOT EXISTS idx_sales_tracking_token ON sales(tracking_token)`],
    ["idx_replacement_shipments_courier_service", () => sql`CREATE INDEX IF NOT EXISTS idx_replacement_shipments_courier_service ON replacement_shipments(courier_service_id)`],
    ["idx_replacement_shipments_tracking_id", () => sql`CREATE INDEX IF NOT EXISTS idx_replacement_shipments_tracking_id ON replacement_shipments(tracking_id)`],
    ["idx_customers_phone", () => sql`CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone)`],
    ["idx_customers_name", () => sql`CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name)`],


    ["idx_crm_lead_act_lead", () => sql`CREATE INDEX IF NOT EXISTS idx_crm_lead_act_lead ON crm_lead_activities(lead_id)`],
    ["idx_crm_lead_act_comp", () => sql`CREATE INDEX IF NOT EXISTS idx_crm_lead_act_comp ON crm_lead_activities(company_id)`],
    ["idx_crm_leads_company_id", () => sql`CREATE INDEX IF NOT EXISTS idx_crm_leads_company_id ON crm_leads(company_id)`],
    ["idx_crm_leads_device_id", () => sql`CREATE INDEX IF NOT EXISTS idx_crm_leads_device_id ON crm_leads(device_id)`],
    ["idx_crm_leads_agency_id", () => sql`CREATE INDEX IF NOT EXISTS idx_crm_leads_agency_id ON crm_leads(agency_id)`],
    ["idx_crm_leads_status", () => sql`CREATE INDEX IF NOT EXISTS idx_crm_leads_status ON crm_leads(status)`],
    ["idx_crm_leads_assigned_to", () => sql`CREATE INDEX IF NOT EXISTS idx_crm_leads_assigned_to ON crm_leads(assigned_to)`],
    ["idx_crm_leads_created_at", () => sql`CREATE INDEX IF NOT EXISTS idx_crm_leads_created_at ON crm_leads(created_at)`],
    ["idx_crm_leads_external_lead_id", () => sql`CREATE INDEX IF NOT EXISTS idx_crm_leads_external_lead_id ON crm_leads(external_lead_id)`],
    ["idx_crm_agencies_company_id", () => sql`CREATE INDEX IF NOT EXISTS idx_crm_agencies_company_id ON crm_agencies(company_id)`],
    ["idx_crm_agencies_device_id", () => sql`CREATE INDEX IF NOT EXISTS idx_crm_agencies_device_id ON crm_agencies(device_id)`],
    ["idx_crm_agencies_status", () => sql`CREATE INDEX IF NOT EXISTS idx_crm_agencies_status ON crm_agencies(status)`],

    // Core high-traffic relational indexes to eliminate sequential table scans
    ["idx_purchase_items_purchase_id", () => sql`CREATE INDEX IF NOT EXISTS idx_purchase_items_purchase_id ON purchase_items(purchase_id)`],
    ["idx_purchase_items_product_id", () => sql`CREATE INDEX IF NOT EXISTS idx_purchase_items_product_id ON purchase_items(product_id)`],
    ["idx_purchase_items_variant_id", () => sql`CREATE INDEX IF NOT EXISTS idx_purchase_items_variant_id ON purchase_items(product_variant_id)`],
    ["idx_sale_batch_allocations_item_id", () => sql`CREATE INDEX IF NOT EXISTS idx_sale_batch_allocations_item_id ON sale_batch_allocations(sale_item_id)`],
    ["idx_sale_batch_allocations_batch_id", () => sql`CREATE INDEX IF NOT EXISTS idx_sale_batch_allocations_batch_id ON sale_batch_allocations(batch_id)`],
    ["idx_sale_items_product_id", () => sql`CREATE INDEX IF NOT EXISTS idx_sale_items_product_id ON sale_items(product_id)`],
    ["idx_sale_items_variant_id", () => sql`CREATE INDEX IF NOT EXISTS idx_sale_items_variant_id ON sale_items(product_variant_id)`],
    ["idx_devices_company_id", () => sql`CREATE INDEX IF NOT EXISTS idx_devices_company_id ON devices(company_id)`],
    ["idx_purchases_device_id", () => sql`CREATE INDEX IF NOT EXISTS idx_purchases_device_id ON purchases(device_id)`],
    ["idx_purchases_status", () => sql`CREATE INDEX IF NOT EXISTS idx_purchases_status ON purchases(status)`],
    ["idx_purchases_created_by", () => sql`CREATE INDEX IF NOT EXISTS idx_purchases_created_by ON purchases(created_by)`],
    ["idx_sales_staff_device_status", () => sql`CREATE INDEX IF NOT EXISTS idx_sales_staff_device_status ON sales(device_id, staff_id, status)`],
    ["idx_ft_device_staff", () => sql`CREATE INDEX IF NOT EXISTS idx_ft_device_staff ON financial_transactions(device_id, staff_id)`],
    ["idx_ft_status_type", () => sql`CREATE INDEX IF NOT EXISTS idx_ft_status_type ON financial_transactions(transaction_type, status)`],
  ]

  for (const [label, fn] of indexes) {
    await runSafe(label, fn)
  }
}

async function backfillCustomerAddressesFromSales() {
  console.log("\n── Backfilling customer addresses from historical sales ──\n")
  try {
    const salesWithAddresses = (await sql`
      SELECT customer_id, shipping_address, shipping_street, shipping_city, shipping_district, shipping_state, shipping_pincode, shipping_landmark, shipping_address_type, customer_phone_override
      FROM sales
      WHERE customer_id IS NOT NULL
        AND (
          (shipping_address IS NOT NULL AND shipping_address != '') OR
          (shipping_street IS NOT NULL AND shipping_street != '') OR
          (shipping_city IS NOT NULL AND shipping_city != '') OR
          (shipping_pincode IS NOT NULL AND shipping_pincode != '')
        )
      ORDER BY id ASC
    `) as any[]

    console.log(`Found ${salesWithAddresses.length} historical sales with shipping addresses to verify/backfill.`)

    const { syncCustomerShippingAddress } = await import("../app/actions/customer-actions")

    let syncedCount = 0
    for (const sale of salesWithAddresses) {
      const res = await syncCustomerShippingAddress(Number(sale.customer_id), {
        shipping_street: sale.shipping_street,
        shipping_city: sale.shipping_city,
        shipping_district: sale.shipping_district,
        shipping_state: sale.shipping_state,
        shipping_pincode: sale.shipping_pincode,
        shipping_landmark: sale.shipping_landmark,
        shipping_address_type: sale.shipping_address_type || "Shipping Address",
        shipping_address: sale.shipping_address,
        customer_phone_override: sale.customer_phone_override,
      })
      if (res.success && !res.duplicated) {
        syncedCount++
      }
    }

    console.log(`  ✓ Synced ${syncedCount} missing customer addresses from historical sales.`)
  } catch (err: any) {
    console.error("  ✗ Backfill customer addresses error:", err.message)
  }
}

async function backfillTransactionPayments() {
  console.log("\n── Backfilling transaction_payments from legacy sales & purchases ──\n")

  await runSafe("backfill sales transaction payments", async () => {
    await sql`
      INSERT INTO transaction_payments (sale_id, payment_method, amount, payment_date)
      SELECT s.id, COALESCE(NULLIF(s.payment_method, ''), 'Cash'), s.received_amount, COALESCE(s.sale_date, NOW())
      FROM sales s
      WHERE s.received_amount > 0
        AND NOT EXISTS (
          SELECT 1 FROM transaction_payments tp WHERE tp.sale_id = s.id
        )
    `
  })

  await runSafe("backfill purchases transaction payments", async () => {
    await sql`
      INSERT INTO transaction_payments (purchase_id, payment_method, amount, payment_date)
      SELECT p.id, COALESCE(NULLIF(p.payment_method, ''), 'Cash'), p.received_amount, COALESCE(p.purchase_date, NOW())
      FROM purchases p
      WHERE p.received_amount > 0
        AND NOT EXISTS (
          SELECT 1 FROM transaction_payments tp WHERE tp.purchase_id = p.id
        )
    `
  })
}

async function createInventoryLedgerTrigger() {
  await runSafe("inventory batch ledger synchronization trigger", async () => {
    await sql.unsafe(`
      CREATE OR REPLACE FUNCTION sync_product_batch_remaining_quantity()
      RETURNS TRIGGER AS $$
      DECLARE affected_batch_id INTEGER;
      BEGIN
        affected_batch_id := COALESCE(NEW.batch_id, OLD.batch_id);
        UPDATE product_batches
        SET remaining_quantity = COALESCE((
          SELECT SUM(stock) FROM product_batch_device_stock WHERE batch_id = affected_batch_id
        ), 0), updated_at = NOW()
        WHERE id = affected_batch_id;
        RETURN COALESCE(NEW, OLD);
      END;
      $$ LANGUAGE plpgsql;
      DROP TRIGGER IF EXISTS product_batch_stock_sync_remaining_quantity ON product_batch_device_stock;
      CREATE TRIGGER product_batch_stock_sync_remaining_quantity
      AFTER INSERT OR UPDATE OF stock OR DELETE ON product_batch_device_stock
      FOR EACH ROW EXECUTE FUNCTION sync_product_batch_remaining_quantity();
      UPDATE product_batches pb
      SET remaining_quantity = COALESCE((
        SELECT SUM(pbds.stock) FROM product_batch_device_stock pbds WHERE pbds.batch_id = pb.id
      ), 0), updated_at = NOW();
    `)
  })
}

async function seedAdmin() {
  console.log("\n── Admin seed ──\n")

  const existing = await sql`SELECT COUNT(*)::int AS count FROM admins`
  if ((existing[0]?.count ?? 0) > 0) {
    console.log("  ✓ admins already populated (skipped)")
    return
  }

  const seedEmail = process.env.ADMIN_SEED_EMAIL?.trim().toLowerCase()
  const seedPassword = process.env.ADMIN_SEED_PASSWORD
  const seedName = process.env.ADMIN_SEED_NAME?.trim() || "Platform Admin"

  if (!seedEmail || !seedPassword) {
    console.log("  ⚠ ADMIN_SEED_EMAIL / ADMIN_SEED_PASSWORD not set (skipped)")
    return
  }

  const passwordHash = await hashPassword(seedPassword)
  await sql`
    INSERT INTO admins (name, email, password_hash)
    VALUES (${seedName}, ${seedEmail}, ${passwordHash})
    ON CONFLICT (email) DO NOTHING
  `
  console.log(`  ✓ seeded admin ${seedEmail}`)
}

async function migrate() {
  console.log("╔══════════════════════════════════════╗")
  console.log("║     MOTOCLUB Database Migration      ║")
  console.log("╚══════════════════════════════════════╝")

  try {
    await sql`SELECT 1`
    console.log("\n✓ Database connection OK")
  } catch (err: any) {
    console.error("\n✗ Cannot connect to database:", err.message)
    process.exit(1)
  }

  try {
    await createTables()
    await upgradeLegacyColumns()
    await addForeignKeys()
    await migrateManualEntryCategories()
    await dropLegacyTables()
    await createIndexes()
    await backfillCustomerAddressesFromSales()
    await backfillTransactionPayments()
    await createInventoryLedgerTrigger()
    await sql`ALTER TABLE purchases ADD COLUMN IF NOT EXISTS staff_id INTEGER;`
    await sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS logistics_staff_id INTEGER;`
    await sql`ALTER TABLE customers ADD COLUMN IF NOT EXISTS linked_supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL;`
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_linked_supplier_id ON customers(linked_supplier_id) WHERE linked_supplier_id IS NOT NULL;`
    await sql`ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS break_minutes INTEGER DEFAULT 0;`
    await sql`ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS breaks JSONB DEFAULT '[]'::jsonb;`
    await sql`ALTER TABLE staff ADD COLUMN IF NOT EXISTS user_type VARCHAR(20) NOT NULL DEFAULT 'staff';`
    await sql`ALTER TABLE staff ADD COLUMN IF NOT EXISTS staff_since TIMESTAMPTZ;`
    await sql`
      CREATE TABLE IF NOT EXISTS attendance_requests (
        id SERIAL PRIMARY KEY,
        company_id INTEGER,
        device_id INTEGER NOT NULL,
        staff_id INTEGER NOT NULL,
        date DATE NOT NULL,
        request_type VARCHAR(20) NOT NULL CHECK (request_type IN ('check_in', 'check_out')),
        requested_time TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        approved_time TIMESTAMPTZ,
        reviewed_by_admin_id INTEGER,
        reviewed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_attendance_requests_device_status ON attendance_requests (device_id, status, date DESC);`
    await sql`ALTER TABLE staff_requests ADD COLUMN IF NOT EXISTS payment_month VARCHAR(7);`
    await sql`
      CREATE TABLE IF NOT EXISTS product_combos (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        image_url TEXT,
        original_total NUMERIC(10, 2) NOT NULL,
        calculated_total NUMERIC(10, 2) NOT NULL,
        combo_price NUMERIC(10, 2) NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT true,
        start_date DATE,
        end_date DATE,
        device_id INTEGER,
        company_id INTEGER,
        approval_status VARCHAR(20) NOT NULL DEFAULT 'pending',
        reviewed_by INTEGER,
        reviewed_at TIMESTAMPTZ,
        rejection_reason TEXT,
        created_by INTEGER,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `
    await sql`ALTER TABLE product_combos ADD COLUMN IF NOT EXISTS image_url TEXT;`
    await sql`ALTER TABLE product_combos ADD COLUMN IF NOT EXISTS device_id INTEGER;`
    await sql`ALTER TABLE product_combos ADD COLUMN IF NOT EXISTS company_id INTEGER;`
    await sql`ALTER TABLE product_combos ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) NOT NULL DEFAULT 'pending';`
    await sql`ALTER TABLE product_combos ADD COLUMN IF NOT EXISTS reviewed_by INTEGER;`
    await sql`ALTER TABLE product_combos ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;`
    await sql`ALTER TABLE product_combos ADD COLUMN IF NOT EXISTS rejection_reason TEXT;`
    await sql`
      CREATE TABLE IF NOT EXISTS product_combo_items (
        id SERIAL PRIMARY KEY,
        combo_id INTEGER NOT NULL REFERENCES product_combos(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL REFERENCES products(id),
        variant_id INTEGER REFERENCES product_variants(id),
        quantity INTEGER NOT NULL DEFAULT 1,
        discount_percentage NUMERIC(5, 2) NOT NULL,
        original_price NUMERIC(10, 2) NOT NULL,
        offer_price NUMERIC(10, 2) NOT NULL
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_product_combos_active_dates ON product_combos (is_active, start_date, end_date);`
    await sql`CREATE INDEX IF NOT EXISTS idx_product_combos_company_device ON product_combos (company_id, device_id);`
    await sql`CREATE INDEX IF NOT EXISTS idx_product_combos_approval ON product_combos (approval_status, is_active, start_date, end_date);`
    await sql`CREATE INDEX IF NOT EXISTS idx_product_combo_items_combo_id ON product_combo_items (combo_id);`
    await seedAdmin()
  } catch {
    console.error("\n✗ Migration failed. See errors above.")
    process.exit(1)
  }

  console.log("\n══════════════════════════════════════")
  console.log("  Migration completed ✓")
  console.log("══════════════════════════════════════\n")

  process.exit(0)
}

void migrate()



