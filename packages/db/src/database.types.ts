
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "graphql_public": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "graphql":
{ Args: { "extensions"?: Json,"operationName"?: string,"query"?: string,"variables"?: Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"platform": {
          Tables: {
            "agreement_versions": {
                  Row: {
                    "created_at": string,"created_by": string,"format": number,"hash": string,"id": string,"tenant_id": string,"texts": NonNullable<Json>,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"format": number,"hash": string,"id"?: string,"tenant_id": string,"texts": NonNullable<Json>,"version": number
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"format"?: number,"hash"?: string,"id"?: string,"tenant_id"?: string,"texts"?: NonNullable<Json>,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "agreement_versions_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "agreement_versions_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"agreements": {
                  Row: {
                    "address": string | null,"answer": string,"checked_at": string | null,"checked_by": string | null,"content": NonNullable<Json>,"content_hash": string,"customer_id": string,"differs": (string)[],"drawing": number,"email": string | null,"erased_at": string | null,"given_by": string,"id": string,"language": string,"name": string | null,"nationality": string | null,"order_id": string,"page_key": string,"personal_hash": string,"phone": string | null,"random": string | null,"signed_at": string,"strokes": Json | null,"tenant_id": string,"version_id": string,"way": string,"withdrawn_at": string | null,"withdrawn_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: string | null,"answer": string,"checked_at"?: string | null,"checked_by"?: string | null,"content": NonNullable<Json>,"content_hash": string,"customer_id": string,"differs": (string)[],"drawing": number,"email"?: string | null,"erased_at"?: string | null,"given_by": string,"id"?: string,"language": string,"name"?: string | null,"nationality"?: string | null,"order_id": string,"page_key": string,"personal_hash": string,"phone"?: string | null,"random"?: string | null,"signed_at": string,"strokes"?: Json | null,"tenant_id": string,"version_id": string,"way": string,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null
                  }
                  Update: {
                    "address"?: string | null,"answer"?: string,"checked_at"?: string | null,"checked_by"?: string | null,"content"?: NonNullable<Json>,"content_hash"?: string,"customer_id"?: string,"differs"?: (string)[],"drawing"?: number,"email"?: string | null,"erased_at"?: string | null,"given_by"?: string,"id"?: string,"language"?: string,"name"?: string | null,"nationality"?: string | null,"order_id"?: string,"page_key"?: string,"personal_hash"?: string,"phone"?: string | null,"random"?: string | null,"signed_at"?: string,"strokes"?: Json | null,"tenant_id"?: string,"version_id"?: string,"way"?: string,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "agreements_checked_by_fkey"
      columns: ["checked_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "agreements_given_by_fkey"
      columns: ["given_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "agreements_order_fkey"
      columns: ["tenant_id","order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "agreements_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "agreements_version_fkey"
      columns: ["tenant_id","version_id"]
isOneToOne: false
      referencedRelation: "agreement_versions"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "agreements_withdrawn_by_fkey"
      columns: ["withdrawn_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"audit_events": {
                  Row: {
                    "action": string,"actor": string | null,"after": Json | null,"at": string,"before": Json | null,"entity": string,"entity_id": string,"id": number,"tenant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor"?: string | null,"after"?: Json | null,"at"?: string,"before"?: Json | null,"entity": string,"entity_id": string,"id"?: never,"tenant_id": string
                  }
                  Update: {
                    "action"?: string,"actor"?: string | null,"after"?: Json | null,"at"?: string,"before"?: Json | null,"entity"?: string,"entity_id"?: string,"id"?: never,"tenant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "audit_events_actor_fkey"
      columns: ["actor"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "audit_events_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"cash_close_items": {
                  Row: {
                    "amount": number,"bucket": string,"business_date": string,"close_id": string,"collection_id": string | null,"expense_id": string | null,"id": string,"late": boolean,"live": boolean,"payment_id": string | null,"tenant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount": number,"bucket": string,"business_date": string,"close_id": string,"collection_id"?: string | null,"expense_id"?: string | null,"id"?: string,"late": boolean,"live"?: boolean,"payment_id"?: string | null,"tenant_id": string
                  }
                  Update: {
                    "amount"?: number,"bucket"?: string,"business_date"?: string,"close_id"?: string,"collection_id"?: string | null,"expense_id"?: string | null,"id"?: string,"late"?: boolean,"live"?: boolean,"payment_id"?: string | null,"tenant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "cash_close_items_close_fkey"
      columns: ["tenant_id","close_id"]
isOneToOne: false
      referencedRelation: "cash_closes"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "cash_close_items_collection_fkey"
      columns: ["tenant_id","collection_id"]
isOneToOne: false
      referencedRelation: "cash_collections"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "cash_close_items_expense_fkey"
      columns: ["tenant_id","expense_id"]
isOneToOne: false
      referencedRelation: "cash_expenses"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "cash_close_items_payment_fkey"
      columns: ["tenant_id","payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "cash_close_items_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"cash_closes": {
                  Row: {
                    "at": string,"business_date": string,"cash_collected": number,"cash_in": number,"cash_paid_out": number,"cash_refunds": number,"cash_removed": number,"cash_removed_before": number,"closed_by": string,"counted_cash": number,"created_at": string,"currency": string,"deposit_cash_in": number,"deposit_cash_out": number,"difference": number,"expected_cash": number,"float_carried": number | null,"id": string,"idempotency_key": string,"location_id": string,"note": string | null,"opening_float": number,"reopen_reason": string | null,"reopened_at": string | null,"reopened_by": string | null,"status": string,"tenant_id": string,"timezone": string
                  }
                  ComputedFields: never
                  Insert: {
                    "at": string,"business_date": string,"cash_collected"?: number,"cash_in": number,"cash_paid_out": number,"cash_refunds": number,"cash_removed"?: number,"cash_removed_before"?: number,"closed_by": string,"counted_cash": number,"created_at"?: string,"currency": string,"deposit_cash_in": number,"deposit_cash_out": number,"difference": number,"expected_cash": number,"float_carried"?: number | null,"id"?: string,"idempotency_key": string,"location_id": string,"note"?: string | null,"opening_float": number,"reopen_reason"?: string | null,"reopened_at"?: string | null,"reopened_by"?: string | null,"status"?: string,"tenant_id": string,"timezone": string
                  }
                  Update: {
                    "at"?: string,"business_date"?: string,"cash_collected"?: number,"cash_in"?: number,"cash_paid_out"?: number,"cash_refunds"?: number,"cash_removed"?: number,"cash_removed_before"?: number,"closed_by"?: string,"counted_cash"?: number,"created_at"?: string,"currency"?: string,"deposit_cash_in"?: number,"deposit_cash_out"?: number,"difference"?: number,"expected_cash"?: number,"float_carried"?: number | null,"id"?: string,"idempotency_key"?: string,"location_id"?: string,"note"?: string | null,"opening_float"?: number,"reopen_reason"?: string | null,"reopened_at"?: string | null,"reopened_by"?: string | null,"status"?: string,"tenant_id"?: string,"timezone"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "cash_closes_closed_by_fkey"
      columns: ["closed_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cash_closes_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "cash_closes_location_fkey"
      columns: ["tenant_id","location_id"]
isOneToOne: false
      referencedRelation: "locations"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "cash_closes_reopened_by_fkey"
      columns: ["reopened_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cash_closes_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"cash_collections": {
                  Row: {
                    "amount": number,"at": string,"collected_by": string,"created_at": string,"currency": string,"id": string,"idempotency_key": string,"location_id": string,"note": string | null,"recorded_by": string,"tenant_id": string,"void_reason": string | null,"voided_at": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount": number,"at": string,"collected_by": string,"created_at"?: string,"currency": string,"id"?: string,"idempotency_key": string,"location_id": string,"note"?: string | null,"recorded_by": string,"tenant_id": string,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Update: {
                    "amount"?: number,"at"?: string,"collected_by"?: string,"created_at"?: string,"currency"?: string,"id"?: string,"idempotency_key"?: string,"location_id"?: string,"note"?: string | null,"recorded_by"?: string,"tenant_id"?: string,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "cash_collections_collected_by_fkey"
      columns: ["collected_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cash_collections_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "cash_collections_location_fkey"
      columns: ["tenant_id","location_id"]
isOneToOne: false
      referencedRelation: "locations"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "cash_collections_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cash_collections_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cash_collections_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"cash_expenses": {
                  Row: {
                    "amount": number,"at": string,"business_date": string,"category": string,"created_at": string,"currency": string,"description": string,"id": string,"idempotency_key": string,"location_id": string,"paid_by": string,"recorded_by": string,"tenant_id": string,"void_reason": string | null,"voided_at": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount": number,"at": string,"business_date": string,"category": string,"created_at"?: string,"currency": string,"description": string,"id"?: string,"idempotency_key": string,"location_id": string,"paid_by": string,"recorded_by": string,"tenant_id": string,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Update: {
                    "amount"?: number,"at"?: string,"business_date"?: string,"category"?: string,"created_at"?: string,"currency"?: string,"description"?: string,"id"?: string,"idempotency_key"?: string,"location_id"?: string,"paid_by"?: string,"recorded_by"?: string,"tenant_id"?: string,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "cash_expenses_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "cash_expenses_location_fkey"
      columns: ["tenant_id","location_id"]
isOneToOne: false
      referencedRelation: "locations"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "cash_expenses_paid_by_fkey"
      columns: ["paid_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cash_expenses_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cash_expenses_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cash_expenses_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"coupon_products": {
                  Row: {
                    "coupon_id": string,"product_id": string,"tenant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "coupon_id": string,"product_id": string,"tenant_id": string
                  }
                  Update: {
                    "coupon_id"?: string,"product_id"?: string,"tenant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "coupon_products_tenant_id_coupon_id_fkey"
      columns: ["tenant_id","coupon_id"]
isOneToOne: false
      referencedRelation: "coupons"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "coupon_products_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "coupon_products_tenant_id_product_id_fkey"
      columns: ["tenant_id","product_id"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"coupon_redemptions": {
                  Row: {
                    "amount": number,"booking_id": string,"coupon_id": string,"created_at": string,"customer_id": string | null,"id": string,"redeemed_at": string,"released_at": string | null,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount": number,"booking_id": string,"coupon_id": string,"created_at"?: string,"customer_id"?: string | null,"id"?: string,"redeemed_at"?: string,"released_at"?: string | null,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "amount"?: number,"booking_id"?: string,"coupon_id"?: string,"created_at"?: string,"customer_id"?: string | null,"id"?: string,"redeemed_at"?: string,"released_at"?: string | null,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "coupon_redemptions_customer_fkey"
      columns: ["tenant_id","customer_id"]
isOneToOne: false
      referencedRelation: "customers"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "coupon_redemptions_tenant_id_coupon_id_fkey"
      columns: ["tenant_id","coupon_id"]
isOneToOne: false
      referencedRelation: "coupons"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "coupon_redemptions_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"coupons": {
                  Row: {
                    "active": boolean,"all_products": boolean,"amount": number | null,"archived_at": string | null,"channels": (string)[],"code": string,"created_at": string,"currency": string,"id": string,"kind": string,"max_uses": number | null,"max_uses_per_customer": number | null,"min_days": number | null,"min_spend": number | null,"name": string,"percent_bp": number | null,"pickup_from": string | null,"pickup_to": string | null,"tenant_id": string,"updated_at": string,"valid_from": string | null,"valid_to": string | null,"with_returning_discount": boolean,"with_season_discount": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"all_products"?: boolean,"amount"?: number | null,"archived_at"?: string | null,"channels"?: (string)[],"code": string,"created_at"?: string,"currency": string,"id"?: string,"kind": string,"max_uses"?: number | null,"max_uses_per_customer"?: number | null,"min_days"?: number | null,"min_spend"?: number | null,"name"?: string,"percent_bp"?: number | null,"pickup_from"?: string | null,"pickup_to"?: string | null,"tenant_id": string,"updated_at"?: string,"valid_from"?: string | null,"valid_to"?: string | null,"with_returning_discount"?: boolean,"with_season_discount"?: boolean
                  }
                  Update: {
                    "active"?: boolean,"all_products"?: boolean,"amount"?: number | null,"archived_at"?: string | null,"channels"?: (string)[],"code"?: string,"created_at"?: string,"currency"?: string,"id"?: string,"kind"?: string,"max_uses"?: number | null,"max_uses_per_customer"?: number | null,"min_days"?: number | null,"min_spend"?: number | null,"name"?: string,"percent_bp"?: number | null,"pickup_from"?: string | null,"pickup_to"?: string | null,"tenant_id"?: string,"updated_at"?: string,"valid_from"?: string | null,"valid_to"?: string | null,"with_returning_discount"?: boolean,"with_season_discount"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "coupons_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "coupons_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"customers": {
                  Row: {
                    "anonymised_at": string | null,"anonymised_by": string | null,"archived_at": string | null,"created_at": string,"created_by": string | null,"do_not_rent": boolean,"do_not_rent_at": string | null,"do_not_rent_by": string | null,"do_not_rent_reason": string | null,"email": string | null,"full_name": string,"id": string,"language": string | null,"line_id": string | null,"local_address": string | null,"marketplace_account_id": string | null,"merged_at": string | null,"merged_by": string | null,"merged_into_id": string | null,"nationality": string | null,"notes": string | null,"passport_number": string | null,"phone": string | null,"tags": (string)[],"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "anonymised_at"?: string | null,"anonymised_by"?: string | null,"archived_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"do_not_rent"?: boolean,"do_not_rent_at"?: string | null,"do_not_rent_by"?: string | null,"do_not_rent_reason"?: string | null,"email"?: string | null,"full_name": string,"id"?: string,"language"?: string | null,"line_id"?: string | null,"local_address"?: string | null,"marketplace_account_id"?: string | null,"merged_at"?: string | null,"merged_by"?: string | null,"merged_into_id"?: string | null,"nationality"?: string | null,"notes"?: string | null,"passport_number"?: string | null,"phone"?: string | null,"tags"?: (string)[],"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "anonymised_at"?: string | null,"anonymised_by"?: string | null,"archived_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"do_not_rent"?: boolean,"do_not_rent_at"?: string | null,"do_not_rent_by"?: string | null,"do_not_rent_reason"?: string | null,"email"?: string | null,"full_name"?: string,"id"?: string,"language"?: string | null,"line_id"?: string | null,"local_address"?: string | null,"marketplace_account_id"?: string | null,"merged_at"?: string | null,"merged_by"?: string | null,"merged_into_id"?: string | null,"nationality"?: string | null,"notes"?: string | null,"passport_number"?: string | null,"phone"?: string | null,"tags"?: (string)[],"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "customers_anonymised_by_fkey"
      columns: ["anonymised_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customers_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customers_do_not_rent_by_fkey"
      columns: ["do_not_rent_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customers_marketplace_account_id_fkey"
      columns: ["marketplace_account_id"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customers_merged_by_fkey"
      columns: ["merged_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customers_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "customers_tenant_id_merged_into_id_fkey"
      columns: ["tenant_id","merged_into_id"]
isOneToOne: false
      referencedRelation: "customers"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"document_counters": {
                  Row: {
                    "kind": string,"next_number": number,"tenant_id": string,"year": number
                  }
                  ComputedFields: never
                  Insert: {
                    "kind": string,"next_number": number,"tenant_id": string,"year": number
                  }
                  Update: {
                    "kind"?: string,"next_number"?: number,"tenant_id"?: string,"year"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "document_counters_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"document_settings": {
                  Row: {
                    "address": string | null,"branch": string | null,"created_at": string,"first_numbers": NonNullable<Json>,"footer": string | null,"footer_measured": boolean,"legal_name": string | null,"letters": NonNullable<Json>,"on_by": string | null,"on_since": string | null,"tax_id": string | null,"tenant_id": string,"updated_at": string,"updated_by": string | null,"vat_registered": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: string | null,"branch"?: string | null,"created_at"?: string,"first_numbers"?: NonNullable<Json>,"footer"?: string | null,"footer_measured"?: boolean,"legal_name"?: string | null,"letters"?: NonNullable<Json>,"on_by"?: string | null,"on_since"?: string | null,"tax_id"?: string | null,"tenant_id": string,"updated_at"?: string,"updated_by"?: string | null,"vat_registered"?: boolean
                  }
                  Update: {
                    "address"?: string | null,"branch"?: string | null,"created_at"?: string,"first_numbers"?: NonNullable<Json>,"footer"?: string | null,"footer_measured"?: boolean,"legal_name"?: string | null,"letters"?: NonNullable<Json>,"on_by"?: string | null,"on_since"?: string | null,"tax_id"?: string | null,"tenant_id"?: string,"updated_at"?: string,"updated_by"?: string | null,"vat_registered"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "document_settings_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: true
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"documents": {
                  Row: {
                    "cancel_reason": string | null,"canceled_at": string | null,"canceled_by": string | null,"code": string,"content": NonNullable<Json>,"corrects_document_id": string | null,"created_at": string,"created_by": string | null,"currency": string,"currency_exponent": number,"customer_id": string | null,"doc_date": string,"erased_at": string | null,"first_printed_at": string | null,"first_printed_by": string | null,"id": string,"issued_at": string,"kind": string,"number": number,"order_id": string,"payment_id": string | null,"replaces_document_id": string | null,"status": string,"template_version": number,"tenant_id": string,"total": number,"year": number
                  }
                  ComputedFields: never
                  Insert: {
                    "cancel_reason"?: string | null,"canceled_at"?: string | null,"canceled_by"?: string | null,"code": string,"content": NonNullable<Json>,"corrects_document_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"currency": string,"currency_exponent": number,"customer_id"?: string | null,"doc_date": string,"erased_at"?: string | null,"first_printed_at"?: string | null,"first_printed_by"?: string | null,"id"?: string,"issued_at": string,"kind": string,"number": number,"order_id": string,"payment_id"?: string | null,"replaces_document_id"?: string | null,"status"?: string,"template_version": number,"tenant_id": string,"total": number,"year": number
                  }
                  Update: {
                    "cancel_reason"?: string | null,"canceled_at"?: string | null,"canceled_by"?: string | null,"code"?: string,"content"?: NonNullable<Json>,"corrects_document_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"currency_exponent"?: number,"customer_id"?: string | null,"doc_date"?: string,"erased_at"?: string | null,"first_printed_at"?: string | null,"first_printed_by"?: string | null,"id"?: string,"issued_at"?: string,"kind"?: string,"number"?: number,"order_id"?: string,"payment_id"?: string | null,"replaces_document_id"?: string | null,"status"?: string,"template_version"?: number,"tenant_id"?: string,"total"?: number,"year"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "documents_corrects_fkey"
      columns: ["tenant_id","corrects_document_id"]
isOneToOne: false
      referencedRelation: "documents"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "documents_order_fkey"
      columns: ["tenant_id","order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "documents_payment_fkey"
      columns: ["tenant_id","payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "documents_replaces_fkey"
      columns: ["tenant_id","replaces_document_id"]
isOneToOne: false
      referencedRelation: "documents"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "documents_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"file_access_log": {
                  Row: {
                    "action": string,"at": string,"file_id": string,"id": number,"tenant_id": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"at"?: string,"file_id": string,"id"?: never,"tenant_id": string,"user_id": string
                  }
                  Update: {
                    "action"?: string,"at"?: string,"file_id"?: string,"id"?: never,"tenant_id"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "file_access_log_file_fkey"
      columns: ["tenant_id","file_id"]
isOneToOne: false
      referencedRelation: "files"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "file_access_log_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "file_access_log_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"files": {
                  Row: {
                    "created_at": string,"created_by": string,"delete_problem": string | null,"delete_reason": string | null,"deleted_at": string | null,"deleted_by": string | null,"drive_file_id": string | null,"file_type": string,"folder_id": string,"gone_at": string | null,"id": string,"last_send_at": string,"last_try_at": string | null,"mime": string,"original_fingerprint": string | null,"problem": string | null,"ready_at": string | null,"record_id": string,"record_kind": string,"root_folder_id": string,"said_gone_by": string | null,"sends": NonNullable<Json>,"sha256": string | null,"size": number | null,"state": string,"tenant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at": string,"created_by": string,"delete_problem"?: string | null,"delete_reason"?: string | null,"deleted_at"?: string | null,"deleted_by"?: string | null,"drive_file_id"?: string | null,"file_type": string,"folder_id": string,"gone_at"?: string | null,"id"?: string,"last_send_at": string,"last_try_at"?: string | null,"mime": string,"original_fingerprint"?: string | null,"problem"?: string | null,"ready_at"?: string | null,"record_id": string,"record_kind": string,"root_folder_id": string,"said_gone_by"?: string | null,"sends"?: NonNullable<Json>,"sha256"?: string | null,"size"?: number | null,"state"?: string,"tenant_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"delete_problem"?: string | null,"delete_reason"?: string | null,"deleted_at"?: string | null,"deleted_by"?: string | null,"drive_file_id"?: string | null,"file_type"?: string,"folder_id"?: string,"gone_at"?: string | null,"id"?: string,"last_send_at"?: string,"last_try_at"?: string | null,"mime"?: string,"original_fingerprint"?: string | null,"problem"?: string | null,"ready_at"?: string | null,"record_id"?: string,"record_kind"?: string,"root_folder_id"?: string,"said_gone_by"?: string | null,"sends"?: NonNullable<Json>,"sha256"?: string | null,"size"?: number | null,"state"?: string,"tenant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "files_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "files_deleted_by_fkey"
      columns: ["deleted_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "files_said_gone_by_fkey"
      columns: ["said_gone_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "files_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"inspections": {
                  Row: {
                    "at": string,"corrects_id": string | null,"created_at": string,"fuel_eighths": number | null,"id": string,"kind": string,"no_reading_reason": string | null,"odometer_km": number | null,"odometer_typed": number | null,"odometer_unit": string | null,"order_id": string,"reading_id": string | null,"recorded_by": string | null,"rental_id": string,"reservation_id": string,"seq": number,"tenant_id": string,"unit_id": string,"via": string,"voided_at": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "at": string,"corrects_id"?: string | null,"created_at"?: string,"fuel_eighths"?: number | null,"id"?: string,"kind": string,"no_reading_reason"?: string | null,"odometer_km"?: number | null,"odometer_typed"?: number | null,"odometer_unit"?: string | null,"order_id": string,"reading_id"?: string | null,"recorded_by"?: string | null,"rental_id": string,"reservation_id": string,"seq"?: never,"tenant_id": string,"unit_id": string,"via": string,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Update: {
                    "at"?: string,"corrects_id"?: string | null,"created_at"?: string,"fuel_eighths"?: number | null,"id"?: string,"kind"?: string,"no_reading_reason"?: string | null,"odometer_km"?: number | null,"odometer_typed"?: number | null,"odometer_unit"?: string | null,"order_id"?: string,"reading_id"?: string | null,"recorded_by"?: string | null,"rental_id"?: string,"reservation_id"?: string,"seq"?: never,"tenant_id"?: string,"unit_id"?: string,"via"?: string,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "inspections_corrects_fkey"
      columns: ["tenant_id","corrects_id"]
isOneToOne: false
      referencedRelation: "inspections"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "inspections_order_fkey"
      columns: ["tenant_id","order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "inspections_reading_fkey"
      columns: ["tenant_id","reading_id"]
isOneToOne: false
      referencedRelation: "odometer_readings"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "inspections_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inspections_rental_fkey"
      columns: ["tenant_id","order_id","rental_id"]
isOneToOne: false
      referencedRelation: "rentals"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "inspections_reservation_fkey"
      columns: ["tenant_id","reservation_id"]
isOneToOne: false
      referencedRelation: "reservations"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "inspections_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inspections_unit_fkey"
      columns: ["tenant_id","unit_id"]
isOneToOne: false
      referencedRelation: "units"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "inspections_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"location_closures": {
                  Row: {
                    "created_at": string,"end_date": string,"id": string,"location_id": string,"note": string | null,"repeats_yearly": boolean,"start_date": string,"tenant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"end_date": string,"id"?: string,"location_id": string,"note"?: string | null,"repeats_yearly"?: boolean,"start_date": string,"tenant_id": string
                  }
                  Update: {
                    "created_at"?: string,"end_date"?: string,"id"?: string,"location_id"?: string,"note"?: string | null,"repeats_yearly"?: boolean,"start_date"?: string,"tenant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "location_closures_tenant_id_location_id_fkey"
      columns: ["tenant_id","location_id"]
isOneToOne: false
      referencedRelation: "locations"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"location_hours": {
                  Row: {
                    "close": string,"location_id": string,"open": string,"tenant_id": string,"weekday": number
                  }
                  ComputedFields: never
                  Insert: {
                    "close": string,"location_id": string,"open": string,"tenant_id": string,"weekday": number
                  }
                  Update: {
                    "close"?: string,"location_id"?: string,"open"?: string,"tenant_id"?: string,"weekday"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "location_hours_tenant_id_location_id_fkey"
      columns: ["tenant_id","location_id"]
isOneToOne: false
      referencedRelation: "locations"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"locations": {
                  Row: {
                    "address": string | null,"booking_cutoff_minutes": number | null,"created_at": string,"email": string | null,"geo": unknown,"google_place_id": string | null,"id": string,"is_default": boolean,"line_id": string | null,"maps_url": string | null,"market_id": string | null,"min_days_advance": number | null,"min_days_walkin": number | null,"min_notice_hours": number | null,"name": string,"phone": string | null,"tenant_id": string,"timezone": string,"updated_at": string,"whatsapp": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: string | null,"booking_cutoff_minutes"?: number | null,"created_at"?: string,"email"?: string | null,"geo"?: unknown,"google_place_id"?: string | null,"id"?: string,"is_default"?: boolean,"line_id"?: string | null,"maps_url"?: string | null,"market_id"?: string | null,"min_days_advance"?: number | null,"min_days_walkin"?: number | null,"min_notice_hours"?: number | null,"name": string,"phone"?: string | null,"tenant_id": string,"timezone": string,"updated_at"?: string,"whatsapp"?: string | null
                  }
                  Update: {
                    "address"?: string | null,"booking_cutoff_minutes"?: number | null,"created_at"?: string,"email"?: string | null,"geo"?: unknown,"google_place_id"?: string | null,"id"?: string,"is_default"?: boolean,"line_id"?: string | null,"maps_url"?: string | null,"market_id"?: string | null,"min_days_advance"?: number | null,"min_days_walkin"?: number | null,"min_notice_hours"?: number | null,"name"?: string,"phone"?: string | null,"tenant_id"?: string,"timezone"?: string,"updated_at"?: string,"whatsapp"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "locations_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"maintenance_job_costs": {
                  Row: {
                    "created_at": string,"currency": string,"first_labour_cost": number | null,"first_parts_cost": number | null,"job_id": string,"labour_cost": number | null,"parts_cost": number | null,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"currency": string,"first_labour_cost"?: number | null,"first_parts_cost"?: number | null,"job_id": string,"labour_cost"?: number | null,"parts_cost"?: number | null,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"currency"?: string,"first_labour_cost"?: number | null,"first_parts_cost"?: number | null,"job_id"?: string,"labour_cost"?: number | null,"parts_cost"?: number | null,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "maintenance_job_costs_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "maintenance_job_costs_job_fkey"
      columns: ["tenant_id","job_id"]
isOneToOne: false
      referencedRelation: "maintenance_jobs"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "maintenance_job_costs_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"maintenance_job_tasks": {
                  Row: {
                    "created_at": string,"done_km": number | null,"done_on": string | null,"id": string,"is_history": boolean,"job_id": string,"note": string | null,"task_id": string,"tenant_id": string,"unit_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"done_km"?: number | null,"done_on"?: string | null,"id"?: string,"is_history"?: boolean,"job_id": string,"note"?: string | null,"task_id": string,"tenant_id": string,"unit_id": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"done_km"?: number | null,"done_on"?: string | null,"id"?: string,"is_history"?: boolean,"job_id"?: string,"note"?: string | null,"task_id"?: string,"tenant_id"?: string,"unit_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "maintenance_job_tasks_job_fkey"
      columns: ["tenant_id","unit_id","job_id"]
isOneToOne: false
      referencedRelation: "maintenance_jobs"
      referencedColumns: ["tenant_id","unit_id","id"]
    },{
      foreignKeyName: "maintenance_job_tasks_task_fkey"
      columns: ["tenant_id","task_id"]
isOneToOne: false
      referencedRelation: "service_tasks"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "maintenance_job_tasks_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"maintenance_jobs": {
                  Row: {
                    "block_id": string | null,"closed_at": string | null,"created_at": string,"created_by": string | null,"done_by_kind": string | null,"done_by_user": string | null,"done_on": string | null,"earlier_block_ids": (string)[],"garage_name": string | null,"id": string,"idempotency_key": string | null,"is_history": boolean,"notes": string | null,"odometer_km": number | null,"opened_at": string,"request_hash": string | null,"status": string,"tenant_id": string,"unit_id": string,"updated_at": string,"void_reason": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "block_id"?: string | null,"closed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"done_by_kind"?: string | null,"done_by_user"?: string | null,"done_on"?: string | null,"earlier_block_ids"?: (string)[],"garage_name"?: string | null,"id"?: string,"idempotency_key"?: string | null,"is_history"?: boolean,"notes"?: string | null,"odometer_km"?: number | null,"opened_at"?: string,"request_hash"?: string | null,"status"?: string,"tenant_id": string,"unit_id": string,"updated_at"?: string,"void_reason"?: string | null,"voided_by"?: string | null
                  }
                  Update: {
                    "block_id"?: string | null,"closed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"done_by_kind"?: string | null,"done_by_user"?: string | null,"done_on"?: string | null,"earlier_block_ids"?: (string)[],"garage_name"?: string | null,"id"?: string,"idempotency_key"?: string | null,"is_history"?: boolean,"notes"?: string | null,"odometer_km"?: number | null,"opened_at"?: string,"request_hash"?: string | null,"status"?: string,"tenant_id"?: string,"unit_id"?: string,"updated_at"?: string,"void_reason"?: string | null,"voided_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "maintenance_jobs_block_fkey"
      columns: ["tenant_id","block_id"]
isOneToOne: false
      referencedRelation: "unit_blocks"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "maintenance_jobs_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "maintenance_jobs_done_by_user_fkey"
      columns: ["done_by_user"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "maintenance_jobs_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "maintenance_jobs_unit_fkey"
      columns: ["tenant_id","unit_id"]
isOneToOne: false
      referencedRelation: "units"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "maintenance_jobs_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"memberships": {
                  Row: {
                    "created_at": string,"id": string,"role": Database["platform"]['Enums']["platform_role"],"tenant_id": string,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"role": Database["platform"]['Enums']["platform_role"],"tenant_id": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"role"?: Database["platform"]['Enums']["platform_role"],"tenant_id"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "memberships_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "memberships_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"notification_outbox": {
                  Row: {
                    "attempts": number,"channel": string,"claimed_until": string | null,"created_at": string,"customer_id": string | null,"dedupe_key": string,"delivered_at": string | null,"due_at": string,"expired_at": string | null,"failed_at": string | null,"first_tried_at": string | null,"held_reason": string | null,"id": number,"kind": string,"last_error": string | null,"next_attempt_at": string | null,"payload": NonNullable<Json>,"recipient": string,"returned_at": string | null,"returned_why": string | null,"sent_at": string | null,"shown_address": string | null,"stale_after": string | null,"status": string,"tenant_id": string,"tried_address": string | null,"tried_customer_id": string | null,"tried_payload": Json | null,"tries": number,"words": Json | null
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"channel"?: string,"claimed_until"?: string | null,"created_at"?: string,"customer_id"?: string | null,"dedupe_key": string,"delivered_at"?: string | null,"due_at"?: string,"expired_at"?: string | null,"failed_at"?: string | null,"first_tried_at"?: string | null,"held_reason"?: string | null,"id"?: never,"kind": string,"last_error"?: string | null,"next_attempt_at"?: string | null,"payload": NonNullable<Json>,"recipient"?: string,"returned_at"?: string | null,"returned_why"?: string | null,"sent_at"?: string | null,"shown_address"?: string | null,"stale_after"?: string | null,"status"?: string,"tenant_id": string,"tried_address"?: string | null,"tried_customer_id"?: string | null,"tried_payload"?: Json | null,"tries"?: number,"words"?: Json | null
                  }
                  Update: {
                    "attempts"?: number,"channel"?: string,"claimed_until"?: string | null,"created_at"?: string,"customer_id"?: string | null,"dedupe_key"?: string,"delivered_at"?: string | null,"due_at"?: string,"expired_at"?: string | null,"failed_at"?: string | null,"first_tried_at"?: string | null,"held_reason"?: string | null,"id"?: never,"kind"?: string,"last_error"?: string | null,"next_attempt_at"?: string | null,"payload"?: NonNullable<Json>,"recipient"?: string,"returned_at"?: string | null,"returned_why"?: string | null,"sent_at"?: string | null,"shown_address"?: string | null,"stale_after"?: string | null,"status"?: string,"tenant_id"?: string,"tried_address"?: string | null,"tried_customer_id"?: string | null,"tried_payload"?: Json | null,"tries"?: number,"words"?: Json | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "notification_outbox_customer_fkey"
      columns: ["tenant_id","customer_id"]
isOneToOne: false
      referencedRelation: "customers"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "notification_outbox_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"odometer_readings": {
                  Row: {
                    "at": string,"created_at": string,"id": string,"is_correction": boolean,"job_id": string | null,"km": number,"note": string | null,"recorded_by": string | null,"rental_id": string | null,"seq": number,"source": string,"superseded_by": string | null,"tenant_id": string,"unit_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "at": string,"created_at"?: string,"id"?: string,"is_correction"?: boolean,"job_id"?: string | null,"km": number,"note"?: string | null,"recorded_by"?: string | null,"rental_id"?: string | null,"seq"?: never,"source": string,"superseded_by"?: string | null,"tenant_id": string,"unit_id": string
                  }
                  Update: {
                    "at"?: string,"created_at"?: string,"id"?: string,"is_correction"?: boolean,"job_id"?: string | null,"km"?: number,"note"?: string | null,"recorded_by"?: string | null,"rental_id"?: string | null,"seq"?: never,"source"?: string,"superseded_by"?: string | null,"tenant_id"?: string,"unit_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "odometer_readings_job_fkey"
      columns: ["tenant_id","unit_id","job_id"]
isOneToOne: false
      referencedRelation: "maintenance_jobs"
      referencedColumns: ["tenant_id","unit_id","id"]
    },{
      foreignKeyName: "odometer_readings_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "odometer_readings_rental_fkey"
      columns: ["tenant_id","rental_id"]
isOneToOne: false
      referencedRelation: "rentals"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "odometer_readings_superseded_by_fkey"
      columns: ["tenant_id","superseded_by"]
isOneToOne: false
      referencedRelation: "odometer_readings"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "odometer_readings_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "odometer_readings_unit_fkey"
      columns: ["tenant_id","unit_id"]
isOneToOne: false
      referencedRelation: "units"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"online_booking_settings": {
                  Row: {
                    "cancel_text": string | null,"created_at": string,"enabled": boolean,"pay_now": string,"pay_share_bp": number | null,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cancel_text"?: string | null,"created_at"?: string,"enabled"?: boolean,"pay_now"?: string,"pay_share_bp"?: number | null,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "cancel_text"?: string | null,"created_at"?: string,"enabled"?: boolean,"pay_now"?: string,"pay_share_bp"?: number | null,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "online_booking_settings_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: true
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"order_buyers": {
                  Row: {
                    "address": string | null,"branch": string | null,"created_at": string,"customer_id": string | null,"name": string | null,"order_id": string,"tax_id": string | null,"tenant_id": string,"updated_at": string,"updated_by": string | null,"withholds_tax": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: string | null,"branch"?: string | null,"created_at"?: string,"customer_id"?: string | null,"name"?: string | null,"order_id": string,"tax_id"?: string | null,"tenant_id": string,"updated_at"?: string,"updated_by"?: string | null,"withholds_tax"?: boolean
                  }
                  Update: {
                    "address"?: string | null,"branch"?: string | null,"created_at"?: string,"customer_id"?: string | null,"name"?: string | null,"order_id"?: string,"tax_id"?: string | null,"tenant_id"?: string,"updated_at"?: string,"updated_by"?: string | null,"withholds_tax"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_buyers_order_fkey"
      columns: ["tenant_id","order_id"]
isOneToOne: true
      referencedRelation: "orders"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "order_buyers_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"order_charges": {
                  Row: {
                    "batch": number,"created_at": string,"currency": string,"deposit": number,"due_at": string | null,"id": string,"kind": string,"order_id": string,"priced_at": string,"rate_groups": NonNullable<Json>,"seq": number,"snapshot": NonNullable<Json>,"status": string,"tax_total": number,"tenant_id": string,"total": number,"updated_at": string,"voided_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "batch"?: number,"created_at"?: string,"currency": string,"deposit"?: number,"due_at"?: string | null,"id"?: string,"kind": string,"order_id": string,"priced_at": string,"rate_groups"?: NonNullable<Json>,"seq"?: never,"snapshot": NonNullable<Json>,"status"?: string,"tax_total": number,"tenant_id": string,"total": number,"updated_at"?: string,"voided_at"?: string | null
                  }
                  Update: {
                    "batch"?: number,"created_at"?: string,"currency"?: string,"deposit"?: number,"due_at"?: string | null,"id"?: string,"kind"?: string,"order_id"?: string,"priced_at"?: string,"rate_groups"?: NonNullable<Json>,"seq"?: never,"snapshot"?: NonNullable<Json>,"status"?: string,"tax_total"?: number,"tenant_id"?: string,"total"?: number,"updated_at"?: string,"voided_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_charges_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "order_charges_order_fkey"
      columns: ["tenant_id","order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "order_charges_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"order_counters": {
                  Row: {
                    "next_number": number,"tenant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "next_number"?: number,"tenant_id": string
                  }
                  Update: {
                    "next_number"?: number,"tenant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_counters_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: true
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"order_lines": {
                  Row: {
                    "amount": number,"charge_id": string,"charged_quantity": number | null,"closed_at": string | null,"created_at": string,"currency": string,"deposit": number,"discount_total": number | null,"id": string,"included_quantity": number | null,"kind": string,"list_price": number | null,"note": string | null,"order_id": string,"override_by": string | null,"override_reason": string | null,"period_end": string | null,"period_start": string | null,"position": number,"price_change_carried": boolean,"price_change_den": number | null,"price_change_num": number | null,"price_change_once": boolean,"product_id": string | null,"product_type": string | null,"quantity": number,"rental_id": string | null,"season_total": number | null,"snapshot": Json | null,"tax_amount": number,"tax_inclusive": boolean | null,"tax_profile_id": string | null,"tax_profile_name": string | null,"tax_rate_bp": number | null,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount": number,"charge_id": string,"charged_quantity"?: number | null,"closed_at"?: string | null,"created_at"?: string,"currency": string,"deposit"?: number,"discount_total"?: number | null,"id"?: string,"included_quantity"?: number | null,"kind": string,"list_price"?: number | null,"note"?: string | null,"order_id": string,"override_by"?: string | null,"override_reason"?: string | null,"period_end"?: string | null,"period_start"?: string | null,"position": number,"price_change_carried"?: boolean,"price_change_den"?: number | null,"price_change_num"?: number | null,"price_change_once"?: boolean,"product_id"?: string | null,"product_type"?: string | null,"quantity"?: number,"rental_id"?: string | null,"season_total"?: number | null,"snapshot"?: Json | null,"tax_amount"?: number,"tax_inclusive"?: boolean | null,"tax_profile_id"?: string | null,"tax_profile_name"?: string | null,"tax_rate_bp"?: number | null,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "amount"?: number,"charge_id"?: string,"charged_quantity"?: number | null,"closed_at"?: string | null,"created_at"?: string,"currency"?: string,"deposit"?: number,"discount_total"?: number | null,"id"?: string,"included_quantity"?: number | null,"kind"?: string,"list_price"?: number | null,"note"?: string | null,"order_id"?: string,"override_by"?: string | null,"override_reason"?: string | null,"period_end"?: string | null,"period_start"?: string | null,"position"?: number,"price_change_carried"?: boolean,"price_change_den"?: number | null,"price_change_num"?: number | null,"price_change_once"?: boolean,"product_id"?: string | null,"product_type"?: string | null,"quantity"?: number,"rental_id"?: string | null,"season_total"?: number | null,"snapshot"?: Json | null,"tax_amount"?: number,"tax_inclusive"?: boolean | null,"tax_profile_id"?: string | null,"tax_profile_name"?: string | null,"tax_rate_bp"?: number | null,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_lines_charge_fkey"
      columns: ["tenant_id","order_id","charge_id"]
isOneToOne: false
      referencedRelation: "order_charges"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "order_lines_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "order_lines_order_fkey"
      columns: ["tenant_id","order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "order_lines_override_by_fkey"
      columns: ["override_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_lines_product_fkey"
      columns: ["tenant_id","product_id","product_type"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id","type"]
    },{
      foreignKeyName: "order_lines_rental_fkey"
      columns: ["tenant_id","order_id","rental_id"]
isOneToOne: false
      referencedRelation: "rentals"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "order_lines_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"orders": {
                  Row: {
                    "archived_at": string | null,"cancel_note": string | null,"cancel_reason": string | null,"canceled_at": string | null,"cancelled_by": string | null,"channel": string,"charge_rules": NonNullable<Json>,"code": string,"coupon_amount": number | null,"coupon_id": string | null,"created_at": string,"created_by": string | null,"currency": string,"customer_id": string | null,"deposit_mode": string,"hold_expires_at": string | null,"id": string,"idempotency_key": string | null,"mode": string,"money_after_hold_at": string | null,"no_show": boolean,"notes": string | null,"number": number | null,"payment_after_archive_at": string | null,"request_status": string | null,"status": string,"tenant_id": string,"unarchived_at": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"cancel_note"?: string | null,"cancel_reason"?: string | null,"canceled_at"?: string | null,"cancelled_by"?: string | null,"channel": string,"charge_rules"?: NonNullable<Json>,"code": string,"coupon_amount"?: number | null,"coupon_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"currency": string,"customer_id"?: string | null,"deposit_mode"?: string,"hold_expires_at"?: string | null,"id"?: string,"idempotency_key"?: string | null,"mode": string,"money_after_hold_at"?: string | null,"no_show"?: boolean,"notes"?: string | null,"number"?: number | null,"payment_after_archive_at"?: string | null,"request_status"?: string | null,"status": string,"tenant_id": string,"unarchived_at"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "archived_at"?: string | null,"cancel_note"?: string | null,"cancel_reason"?: string | null,"canceled_at"?: string | null,"cancelled_by"?: string | null,"channel"?: string,"charge_rules"?: NonNullable<Json>,"code"?: string,"coupon_amount"?: number | null,"coupon_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"customer_id"?: string | null,"deposit_mode"?: string,"hold_expires_at"?: string | null,"id"?: string,"idempotency_key"?: string | null,"mode"?: string,"money_after_hold_at"?: string | null,"no_show"?: boolean,"notes"?: string | null,"number"?: number | null,"payment_after_archive_at"?: string | null,"request_status"?: string | null,"status"?: string,"tenant_id"?: string,"unarchived_at"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "orders_coupon_fkey"
      columns: ["tenant_id","coupon_id"]
isOneToOne: false
      referencedRelation: "coupons"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "orders_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "orders_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "orders_customer_fkey"
      columns: ["tenant_id","customer_id"]
isOneToOne: false
      referencedRelation: "customers"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "orders_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"payment_allocations": {
                  Row: {
                    "amount": number,"charge_id": string,"created_at": string,"id": string,"order_id": string,"payment_id": string,"rate_groups": NonNullable<Json>,"reason": string,"tenant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount": number,"charge_id": string,"created_at"?: string,"id"?: string,"order_id": string,"payment_id": string,"rate_groups": NonNullable<Json>,"reason": string,"tenant_id": string
                  }
                  Update: {
                    "amount"?: number,"charge_id"?: string,"created_at"?: string,"id"?: string,"order_id"?: string,"payment_id"?: string,"rate_groups"?: NonNullable<Json>,"reason"?: string,"tenant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payment_allocations_charge_fkey"
      columns: ["tenant_id","order_id","charge_id"]
isOneToOne: false
      referencedRelation: "order_charges"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "payment_allocations_payment_fkey"
      columns: ["tenant_id","order_id","payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "payment_allocations_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"payment_red_lines": {
                  Row: {
                    "amount": number | null,"answer_by": string | null,"created_at": string,"currency": string,"id": string,"note": string | null,"order_id": string,"page_id": string,"ref": string,"settled_at": string | null,"settled_by": string | null,"tenant_id": string,"what": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount"?: number | null,"answer_by"?: string | null,"created_at"?: string,"currency": string,"id"?: string,"note"?: string | null,"order_id": string,"page_id": string,"ref"?: string,"settled_at"?: string | null,"settled_by"?: string | null,"tenant_id": string,"what": string
                  }
                  Update: {
                    "amount"?: number | null,"answer_by"?: string | null,"created_at"?: string,"currency"?: string,"id"?: string,"note"?: string | null,"order_id"?: string,"page_id"?: string,"ref"?: string,"settled_at"?: string | null,"settled_by"?: string | null,"tenant_id"?: string,"what"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payment_red_lines_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"payments": {
                  Row: {
                    "amount": number,"capture_id": string | null,"created_at": string,"currency": string,"deposit_covers": number | null,"deposit_source_id": string | null,"id": string,"idempotency_key": string | null,"invoice_left": Json | null,"kind": string,"method": string | null,"note": string | null,"order_id": string,"provider": string | null,"provider_ref": string | null,"rate_groups": Json | null,"receipt_ref": string | null,"received_at": string,"recorded_by": string | null,"refunds_payment_id": string | null,"reverses_payment_id": string | null,"source": string,"tenant_id": string,"typed_wrong": boolean,"vat_from_invoice": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "amount": number,"capture_id"?: string | null,"created_at"?: string,"currency": string,"deposit_covers"?: number | null,"deposit_source_id"?: string | null,"id"?: string,"idempotency_key"?: string | null,"invoice_left"?: Json | null,"kind": string,"method"?: string | null,"note"?: string | null,"order_id": string,"provider"?: string | null,"provider_ref"?: string | null,"rate_groups"?: Json | null,"receipt_ref"?: string | null,"received_at": string,"recorded_by"?: string | null,"refunds_payment_id"?: string | null,"reverses_payment_id"?: string | null,"source": string,"tenant_id": string,"typed_wrong"?: boolean,"vat_from_invoice"?: boolean
                  }
                  Update: {
                    "amount"?: number,"capture_id"?: string | null,"created_at"?: string,"currency"?: string,"deposit_covers"?: number | null,"deposit_source_id"?: string | null,"id"?: string,"idempotency_key"?: string | null,"invoice_left"?: Json | null,"kind"?: string,"method"?: string | null,"note"?: string | null,"order_id"?: string,"provider"?: string | null,"provider_ref"?: string | null,"rate_groups"?: Json | null,"receipt_ref"?: string | null,"received_at"?: string,"recorded_by"?: string | null,"refunds_payment_id"?: string | null,"reverses_payment_id"?: string | null,"source"?: string,"tenant_id"?: string,"typed_wrong"?: boolean,"vat_from_invoice"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "payments_capture_fkey"
      columns: ["tenant_id","order_id","capture_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "payments_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "payments_deposit_source_fkey"
      columns: ["tenant_id","order_id","deposit_source_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "payments_order_fkey"
      columns: ["tenant_id","order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "payments_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payments_refunds_fkey"
      columns: ["tenant_id","order_id","refunds_payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "payments_reverses_fkey"
      columns: ["tenant_id","order_id","reverses_payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "payments_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"platform_admin_events": {
                  Row: {
                    "actor": string | null,"at": string,"db_role": string,"id": number,"new_row": Json | null,"old_row": Json | null,"operation": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor"?: string | null,"at"?: string,"db_role": string,"id"?: never,"new_row"?: Json | null,"old_row"?: Json | null,"operation": string,"user_id": string
                  }
                  Update: {
                    "actor"?: string | null,"at"?: string,"db_role"?: string,"id"?: never,"new_row"?: Json | null,"old_row"?: Json | null,"operation"?: string,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"platform_admins": {
                  Row: {
                    "created_at": string,"note": string | null,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"note"?: string | null,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"note"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "platform_admins_user_id_fkey"
      columns: ["user_id"]
isOneToOne: true
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"price_rule_products": {
                  Row: {
                    "product_id": string,"rule_id": string,"tenant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "product_id": string,"rule_id": string,"tenant_id": string
                  }
                  Update: {
                    "product_id"?: string,"rule_id"?: string,"tenant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "price_rule_products_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "price_rule_products_tenant_id_product_id_fkey"
      columns: ["tenant_id","product_id"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "price_rule_products_tenant_id_rule_id_fkey"
      columns: ["tenant_id","rule_id"]
isOneToOne: false
      referencedRelation: "price_rules"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"price_rules": {
                  Row: {
                    "active": boolean,"adjust_bp": number,"all_products": boolean,"created_at": string,"ends_on": string,"id": string,"name": string,"repeats_yearly": boolean,"starts_on": string,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"adjust_bp": number,"all_products"?: boolean,"created_at"?: string,"ends_on": string,"id"?: string,"name": string,"repeats_yearly"?: boolean,"starts_on": string,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "active"?: boolean,"adjust_bp"?: number,"all_products"?: boolean,"created_at"?: string,"ends_on"?: string,"id"?: string,"name"?: string,"repeats_yearly"?: boolean,"starts_on"?: string,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "price_rules_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"price_template_days": {
                  Row: {
                    "day": number,"source": string,"template_id": string,"tenant_id": string,"value": number
                  }
                  ComputedFields: never
                  Insert: {
                    "day": number,"source": string,"template_id": string,"tenant_id": string,"value": number
                  }
                  Update: {
                    "day"?: number,"source"?: string,"template_id"?: string,"tenant_id"?: string,"value"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "price_template_days_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "price_template_days_tenant_id_template_id_fkey"
      columns: ["tenant_id","template_id"]
isOneToOne: false
      referencedRelation: "price_templates"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"price_templates": {
                  Row: {
                    "created_at": string,"currency": string,"hourly": number | null,"id": string,"kind": string,"name": string,"product_id": string | null,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"currency": string,"hourly"?: number | null,"id"?: string,"kind": string,"name": string,"product_id"?: string | null,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"currency"?: string,"hourly"?: number | null,"id"?: string,"kind"?: string,"name"?: string,"product_id"?: string | null,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "price_templates_tenant_id_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "price_templates_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "price_templates_tenant_id_product_id_fkey"
      columns: ["tenant_id","product_id"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"pricing_settings": {
                  Row: {
                    "coupons_enabled": boolean,"created_at": string,"currency": string,"day_counting": string,"default_tax_profile_id": string | null,"deposit_amount": number | null,"deposit_mode": string,"deposit_percent_bp": number | null,"late_hourly": boolean,"leftover_default": string,"leftover_options": (string)[],"returning_enabled": boolean,"returning_percent_bp": number | null,"returning_rentals_needed": number,"rounding_step": number | null,"swap_default": string,"swap_keep_discount": boolean,"swap_options": (string)[],"tax_inclusive": boolean,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "coupons_enabled"?: boolean,"created_at"?: string,"currency": string,"day_counting"?: string,"default_tax_profile_id"?: string | null,"deposit_amount"?: number | null,"deposit_mode"?: string,"deposit_percent_bp"?: number | null,"late_hourly"?: boolean,"leftover_default"?: string,"leftover_options"?: (string)[],"returning_enabled"?: boolean,"returning_percent_bp"?: number | null,"returning_rentals_needed"?: number,"rounding_step"?: number | null,"swap_default"?: string,"swap_keep_discount"?: boolean,"swap_options"?: (string)[],"tax_inclusive"?: boolean,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "coupons_enabled"?: boolean,"created_at"?: string,"currency"?: string,"day_counting"?: string,"default_tax_profile_id"?: string | null,"deposit_amount"?: number | null,"deposit_mode"?: string,"deposit_percent_bp"?: number | null,"late_hourly"?: boolean,"leftover_default"?: string,"leftover_options"?: (string)[],"returning_enabled"?: boolean,"returning_percent_bp"?: number | null,"returning_rentals_needed"?: number,"rounding_step"?: number | null,"swap_default"?: string,"swap_keep_discount"?: boolean,"swap_options"?: (string)[],"tax_inclusive"?: boolean,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pricing_settings_tenant_id_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "pricing_settings_tenant_id_default_tax_profile_id_fkey"
      columns: ["tenant_id","default_tax_profile_id"]
isOneToOne: false
      referencedRelation: "tax_profiles"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "pricing_settings_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: true
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"product_extras": {
                  Row: {
                    "created_at": string,"extra_product_id": string,"extra_product_type": string,"id": string,"included_quantity": number,"max_quantity": number | null,"offered": boolean,"product_id": string | null,"product_type": string,"sort_position": number,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"extra_product_id": string,"extra_product_type": string,"id"?: string,"included_quantity"?: number,"max_quantity"?: number | null,"offered"?: boolean,"product_id"?: string | null,"product_type"?: string,"sort_position"?: number,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"extra_product_id"?: string,"extra_product_type"?: string,"id"?: string,"included_quantity"?: number,"max_quantity"?: number | null,"offered"?: boolean,"product_id"?: string | null,"product_type"?: string,"sort_position"?: number,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "product_extras_tenant_id_extra_product_id_extra_product_ty_fkey"
      columns: ["tenant_id","extra_product_id","extra_product_type"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id","type"]
    },{
      foreignKeyName: "product_extras_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "product_extras_tenant_id_product_id_product_type_fkey"
      columns: ["tenant_id","product_id","product_type"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id","type"]
    }
                  ]
                },"product_listings": {
                  Row: {
                    "created_at": string,"enabled": boolean,"instant_units": number,"lead_time_hours": number | null,"product_id": string,"product_type": string,"ready_now": number,"ready_updated_at": string | null,"request_units": number,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"enabled"?: boolean,"instant_units"?: number,"lead_time_hours"?: number | null,"product_id": string,"product_type"?: string,"ready_now"?: number,"ready_updated_at"?: string | null,"request_units"?: number,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"enabled"?: boolean,"instant_units"?: number,"lead_time_hours"?: number | null,"product_id"?: string,"product_type"?: string,"ready_now"?: number,"ready_updated_at"?: string | null,"request_units"?: number,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "product_listings_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "product_listings_tenant_id_product_id_product_type_fkey"
      columns: ["tenant_id","product_id","product_type"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id","type"]
    }
                  ]
                },"product_photos": {
                  Row: {
                    "created_at": string,"large": string,"product_id": string,"product_type": string,"small": string,"tenant_id": string,"updated_at": string,"version": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"large": string,"product_id": string,"product_type"?: string,"small": string,"tenant_id": string,"updated_at"?: string,"version"?: never
                  }
                  Update: {
                    "created_at"?: string,"large"?: string,"product_id"?: string,"product_type"?: string,"small"?: string,"tenant_id"?: string,"updated_at"?: string,"version"?: never
                  }
                  Relationships: [
                    {
      foreignKeyName: "product_photos_product_fkey"
      columns: ["tenant_id","product_id","product_type"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id","type"]
    },{
      foreignKeyName: "product_photos_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"product_pricing": {
                  Row: {
                    "base_amount": number | null,"created_at": string,"currency": string,"deposit": number | null,"long_stay_day": number | null,"price_amount": number | null,"price_period": string | null,"price_template_id": string | null,"pricing_method": string | null,"product_id": string,"product_type": string,"replacement_price": number | null,"tax_profile_id": string | null,"taxable": boolean,"template_kind": string | null,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "base_amount"?: number | null,"created_at"?: string,"currency": string,"deposit"?: number | null,"long_stay_day"?: number | null,"price_amount"?: number | null,"price_period"?: string | null,"price_template_id"?: string | null,"pricing_method"?: string | null,"product_id": string,"product_type": string,"replacement_price"?: number | null,"tax_profile_id"?: string | null,"taxable"?: boolean,"template_kind"?: string | null,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "base_amount"?: number | null,"created_at"?: string,"currency"?: string,"deposit"?: number | null,"long_stay_day"?: number | null,"price_amount"?: number | null,"price_period"?: string | null,"price_template_id"?: string | null,"pricing_method"?: string | null,"product_id"?: string,"product_type"?: string,"replacement_price"?: number | null,"tax_profile_id"?: string | null,"taxable"?: boolean,"template_kind"?: string | null,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "product_pricing_tenant_id_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "product_pricing_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "product_pricing_tenant_id_price_template_id_template_kind_fkey"
      columns: ["tenant_id","price_template_id","template_kind"]
isOneToOne: false
      referencedRelation: "price_templates"
      referencedColumns: ["tenant_id","id","kind"]
    },{
      foreignKeyName: "product_pricing_tenant_id_product_id_product_type_fkey"
      columns: ["tenant_id","product_id","product_type"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id","type"]
    },{
      foreignKeyName: "product_pricing_tenant_id_tax_profile_id_fkey"
      columns: ["tenant_id","tax_profile_id"]
isOneToOne: false
      referencedRelation: "tax_profiles"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"product_year_bands": {
                  Row: {
                    "created_at": string,"id": string,"product_id": string,"tenant_id": string,"year_from": number,"year_to": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"product_id": string,"tenant_id": string,"year_from": number,"year_to": number
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"product_id"?: string,"tenant_id"?: string,"year_from"?: number,"year_to"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "product_year_bands_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "product_year_bands_tenant_id_product_id_fkey"
      columns: ["tenant_id","product_id"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"products": {
                  Row: {
                    "asks_where_to": boolean,"bookable_online": boolean,"buffer_after_minutes": number | null,"buffer_before_minutes": number | null,"catalog_approved_at": string | null,"catalog_id": string | null,"catalog_reject_reason": string | null,"catalog_rejected_at": string | null,"categories": (string)[],"cc": number | null,"created_at": string,"damage_cover": boolean,"description": string | null,"id": string,"licence_class": string | null,"make": string | null,"min_age": number | null,"min_days_advance": number | null,"min_days_walkin": number | null,"model": string | null,"name": string,"photos": (string)[],"retired_at": string | null,"sort_position": number | null,"tenant_id": string,"tracking": string,"transmission": Database["public"]['Enums']["transmission"] | null,"type": string,"updated_at": string,"vehicle_type": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "asks_where_to"?: boolean,"bookable_online"?: boolean,"buffer_after_minutes"?: number | null,"buffer_before_minutes"?: number | null,"catalog_approved_at"?: string | null,"catalog_id"?: string | null,"catalog_reject_reason"?: string | null,"catalog_rejected_at"?: string | null,"categories"?: (string)[],"cc"?: number | null,"created_at"?: string,"damage_cover"?: boolean,"description"?: string | null,"id"?: string,"licence_class"?: string | null,"make"?: string | null,"min_age"?: number | null,"min_days_advance"?: number | null,"min_days_walkin"?: number | null,"model"?: string | null,"name": string,"photos"?: (string)[],"retired_at"?: string | null,"sort_position"?: number | null,"tenant_id": string,"tracking"?: string,"transmission"?: Database["public"]['Enums']["transmission"] | null,"type"?: string,"updated_at"?: string,"vehicle_type"?: string | null
                  }
                  Update: {
                    "asks_where_to"?: boolean,"bookable_online"?: boolean,"buffer_after_minutes"?: number | null,"buffer_before_minutes"?: number | null,"catalog_approved_at"?: string | null,"catalog_id"?: string | null,"catalog_reject_reason"?: string | null,"catalog_rejected_at"?: string | null,"categories"?: (string)[],"cc"?: number | null,"created_at"?: string,"damage_cover"?: boolean,"description"?: string | null,"id"?: string,"licence_class"?: string | null,"make"?: string | null,"min_age"?: number | null,"min_days_advance"?: number | null,"min_days_walkin"?: number | null,"model"?: string | null,"name"?: string,"photos"?: (string)[],"retired_at"?: string | null,"sort_position"?: number | null,"tenant_id"?: string,"tracking"?: string,"transmission"?: Database["public"]['Enums']["transmission"] | null,"type"?: string,"updated_at"?: string,"vehicle_type"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "products_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"rentals": {
                  Row: {
                    "canceled_at": string | null,"created_at": string,"deposit_asked": number | null,"ends_at": string,"id": string,"late_charged": number | null,"location_id": string,"order_id": string,"parent_rental_id": string | null,"picked_up_at": string | null,"picked_up_by": string | null,"position": number,"product_id": string,"product_type": string,"quantity": number,"return_charge_id": string | null,"return_id": string | null,"returned_at": string | null,"returned_by": string | null,"starts_at": string,"status": string,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "canceled_at"?: string | null,"created_at"?: string,"deposit_asked"?: number | null,"ends_at": string,"id"?: string,"late_charged"?: number | null,"location_id": string,"order_id": string,"parent_rental_id"?: string | null,"picked_up_at"?: string | null,"picked_up_by"?: string | null,"position": number,"product_id": string,"product_type": string,"quantity": number,"return_charge_id"?: string | null,"return_id"?: string | null,"returned_at"?: string | null,"returned_by"?: string | null,"starts_at": string,"status": string,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "canceled_at"?: string | null,"created_at"?: string,"deposit_asked"?: number | null,"ends_at"?: string,"id"?: string,"late_charged"?: number | null,"location_id"?: string,"order_id"?: string,"parent_rental_id"?: string | null,"picked_up_at"?: string | null,"picked_up_by"?: string | null,"position"?: number,"product_id"?: string,"product_type"?: string,"quantity"?: number,"return_charge_id"?: string | null,"return_id"?: string | null,"returned_at"?: string | null,"returned_by"?: string | null,"starts_at"?: string,"status"?: string,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "rentals_location_fkey"
      columns: ["tenant_id","location_id"]
isOneToOne: false
      referencedRelation: "locations"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "rentals_order_fkey"
      columns: ["tenant_id","order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "rentals_parent_fkey"
      columns: ["tenant_id","order_id","parent_rental_id"]
isOneToOne: false
      referencedRelation: "rentals"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "rentals_picked_up_by_fkey"
      columns: ["picked_up_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rentals_product_fkey"
      columns: ["tenant_id","product_id","product_type"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id","type"]
    },{
      foreignKeyName: "rentals_return_charge_fkey"
      columns: ["tenant_id","order_id","return_charge_id"]
isOneToOne: false
      referencedRelation: "order_charges"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "rentals_returned_by_fkey"
      columns: ["returned_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rentals_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"reservations": {
                  Row: {
                    "block_period": unknown,"booking_id": string,"channel": string,"created_at": string,"created_by": string | null,"ends_at": string,"hold_expires_at": string | null,"id": string,"location_id": string,"mode": string,"parent_id": string | null,"product_id": string,"product_type": string,"quantity": number,"rental_id": string,"shortage": number,"starts_at": string,"state": string,"swapped_at": string | null,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "block_period": unknown,"booking_id": string,"channel": string,"created_at"?: string,"created_by"?: string | null,"ends_at": string,"hold_expires_at"?: string | null,"id"?: string,"location_id": string,"mode": string,"parent_id"?: string | null,"product_id": string,"product_type": string,"quantity": number,"rental_id": string,"shortage"?: number,"starts_at": string,"state": string,"swapped_at"?: string | null,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "block_period"?: unknown,"booking_id"?: string,"channel"?: string,"created_at"?: string,"created_by"?: string | null,"ends_at"?: string,"hold_expires_at"?: string | null,"id"?: string,"location_id"?: string,"mode"?: string,"parent_id"?: string | null,"product_id"?: string,"product_type"?: string,"quantity"?: number,"rental_id"?: string,"shortage"?: number,"starts_at"?: string,"state"?: string,"swapped_at"?: string | null,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "reservations_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reservations_order_rental_fkey"
      columns: ["tenant_id","booking_id","rental_id"]
isOneToOne: false
      referencedRelation: "rentals"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "reservations_rental_fkey"
      columns: ["tenant_id","rental_id"]
isOneToOne: false
      referencedRelation: "rentals"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "reservations_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reservations_tenant_id_location_id_fkey"
      columns: ["tenant_id","location_id"]
isOneToOne: false
      referencedRelation: "locations"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "reservations_tenant_id_parent_id_fkey"
      columns: ["tenant_id","parent_id"]
isOneToOne: false
      referencedRelation: "reservations"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "reservations_tenant_id_product_id_product_type_fkey"
      columns: ["tenant_id","product_id","product_type"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id","type"]
    }
                  ]
                },"service_schedules": {
                  Row: {
                    "created_at": string,"enabled": boolean,"every_days": number | null,"every_km": number | null,"every_months": number | null,"id": string,"product_id": string | null,"starts_at": string,"task_id": string,"tenant_id": string,"unit_id": string | null,"updated_at": string,"warn_days": number | null,"warn_km": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"enabled"?: boolean,"every_days"?: number | null,"every_km"?: number | null,"every_months"?: number | null,"id"?: string,"product_id"?: string | null,"starts_at": string,"task_id": string,"tenant_id": string,"unit_id"?: string | null,"updated_at"?: string,"warn_days"?: number | null,"warn_km"?: number | null
                  }
                  Update: {
                    "created_at"?: string,"enabled"?: boolean,"every_days"?: number | null,"every_km"?: number | null,"every_months"?: number | null,"id"?: string,"product_id"?: string | null,"starts_at"?: string,"task_id"?: string,"tenant_id"?: string,"unit_id"?: string | null,"updated_at"?: string,"warn_days"?: number | null,"warn_km"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "service_schedules_product_fkey"
      columns: ["tenant_id","product_id"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "service_schedules_task_fkey"
      columns: ["tenant_id","task_id"]
isOneToOne: false
      referencedRelation: "service_tasks"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "service_schedules_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "service_schedules_unit_fkey"
      columns: ["tenant_id","unit_id"]
isOneToOne: false
      referencedRelation: "units"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"service_tasks": {
                  Row: {
                    "archived_at": string | null,"code": string | null,"created_at": string,"id": string,"name": string | null,"position": number,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"code"?: string | null,"created_at"?: string,"id"?: string,"name"?: string | null,"position": number,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "archived_at"?: string | null,"code"?: string | null,"created_at"?: string,"id"?: string,"name"?: string | null,"position"?: number,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "service_tasks_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"staff_charges": {
                  Row: {
                    "charge_id": string,"created_at": string,"created_by": string,"idempotency_key": string,"note": string | null,"order_id": string,"reason": string,"rental_id": string,"tenant_id": string,"unit_id": string,"void_reason": string | null,"voided_at": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "charge_id": string,"created_at": string,"created_by": string,"idempotency_key": string,"note"?: string | null,"order_id": string,"reason": string,"rental_id": string,"tenant_id": string,"unit_id": string,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Update: {
                    "charge_id"?: string,"created_at"?: string,"created_by"?: string,"idempotency_key"?: string,"note"?: string | null,"order_id"?: string,"reason"?: string,"rental_id"?: string,"tenant_id"?: string,"unit_id"?: string,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "staff_charges_charge_fkey"
      columns: ["tenant_id","order_id","charge_id"]
isOneToOne: false
      referencedRelation: "order_charges"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "staff_charges_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "staff_charges_rental_fkey"
      columns: ["tenant_id","order_id","rental_id"]
isOneToOne: false
      referencedRelation: "rentals"
      referencedColumns: ["tenant_id","order_id","id"]
    },{
      foreignKeyName: "staff_charges_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "staff_charges_unit_fkey"
      columns: ["tenant_id","unit_id"]
isOneToOne: false
      referencedRelation: "units"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "staff_charges_voided_by_fkey"
      columns: ["voided_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"stock_movements": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"kind": string,"location_id": string,"note": string | null,"order_line_id": string | null,"product_id": string,"product_type": string,"quantity": number,"tenant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"kind": string,"location_id": string,"note"?: string | null,"order_line_id"?: string | null,"product_id": string,"product_type"?: string,"quantity": number,"tenant_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"kind"?: string,"location_id"?: string,"note"?: string | null,"order_line_id"?: string | null,"product_id"?: string,"product_type"?: string,"quantity"?: number,"tenant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "stock_movements_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "stock_movements_order_line_fkey"
      columns: ["tenant_id","order_line_id"]
isOneToOne: false
      referencedRelation: "order_lines"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "stock_movements_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "stock_movements_tenant_id_location_id_fkey"
      columns: ["tenant_id","location_id"]
isOneToOne: false
      referencedRelation: "locations"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "stock_movements_tenant_id_product_id_product_type_fkey"
      columns: ["tenant_id","product_id","product_type"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id","type"]
    }
                  ]
                },"tax_profiles": {
                  Row: {
                    "archived_at": string | null,"created_at": string,"id": string,"name": string,"rate_bp": number,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"created_at"?: string,"id"?: string,"name": string,"rate_bp": number,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "archived_at"?: string | null,"created_at"?: string,"id"?: string,"name"?: string,"rate_bp"?: number,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "tax_profiles_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    }
                  ]
                },"team_invitations": {
                  Row: {
                    "accepted_at": string | null,"accepted_by": string | null,"created_at": string,"created_by": string,"created_membership_id": string,"expires_at": string,"id": string,"last_day": string,"note": string | null,"role": Database["platform"]['Enums']["platform_role"],"tenant_id": string,"token_hash": string,"withdrawn_at": string | null,"withdrawn_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"created_at": string,"created_by": string,"created_membership_id": string,"expires_at": string,"id"?: string,"last_day": string,"note"?: string | null,"role": Database["platform"]['Enums']["platform_role"],"tenant_id": string,"token_hash": string,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null
                  }
                  Update: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"created_at"?: string,"created_by"?: string,"created_membership_id"?: string,"expires_at"?: string,"id"?: string,"last_day"?: string,"note"?: string | null,"role"?: Database["platform"]['Enums']["platform_role"],"tenant_id"?: string,"token_hash"?: string,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "team_invitations_accepted_by_fkey"
      columns: ["accepted_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "team_invitations_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "team_invitations_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "team_invitations_withdrawn_by_fkey"
      columns: ["withdrawn_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"tenants": {
                  Row: {
                    "allow_overbooking": boolean,"archive_after_days": number,"buffer_after_minutes": number | null,"buffer_before_minutes": number | null,"country": string,"created_at": string,"currency": string,"deposit_vat_mode": string,"distance_unit": string,"end_of_rental_email": boolean,"hold_minutes": number,"id": string,"late_return_grace_minutes": number,"locale": string,"name": string,"no_show_wait_minutes": number,"overdue_alert_days": (number)[],"overdue_customer_days": (number)[],"renewal_digest_day": number | null,"renewal_reminder_days": (number)[],"service_warn_days": number,"service_warn_km": number,"slug": string,"staff_can_change_price": boolean,"staff_can_edit_return_time": boolean,"staff_can_refund": boolean,"staff_can_revert": boolean,"staff_can_see_job_costs": boolean,"staff_can_waive_late_charge": boolean,"staff_can_write_off_credit": boolean,"time_step_minutes": number,"track_maintenance_costs": boolean,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "allow_overbooking"?: boolean,"archive_after_days"?: number,"buffer_after_minutes"?: number | null,"buffer_before_minutes"?: number | null,"country": string,"created_at"?: string,"currency": string,"deposit_vat_mode"?: string,"distance_unit"?: string,"end_of_rental_email"?: boolean,"hold_minutes"?: number,"id"?: string,"late_return_grace_minutes"?: number,"locale": string,"name": string,"no_show_wait_minutes"?: number,"overdue_alert_days"?: (number)[],"overdue_customer_days"?: (number)[],"renewal_digest_day"?: number | null,"renewal_reminder_days"?: (number)[],"service_warn_days"?: number,"service_warn_km"?: number,"slug": string,"staff_can_change_price"?: boolean,"staff_can_edit_return_time"?: boolean,"staff_can_refund"?: boolean,"staff_can_revert"?: boolean,"staff_can_see_job_costs"?: boolean,"staff_can_waive_late_charge"?: boolean,"staff_can_write_off_credit"?: boolean,"time_step_minutes"?: number,"track_maintenance_costs"?: boolean,"updated_at"?: string
                  }
                  Update: {
                    "allow_overbooking"?: boolean,"archive_after_days"?: number,"buffer_after_minutes"?: number | null,"buffer_before_minutes"?: number | null,"country"?: string,"created_at"?: string,"currency"?: string,"deposit_vat_mode"?: string,"distance_unit"?: string,"end_of_rental_email"?: boolean,"hold_minutes"?: number,"id"?: string,"late_return_grace_minutes"?: number,"locale"?: string,"name"?: string,"no_show_wait_minutes"?: number,"overdue_alert_days"?: (number)[],"overdue_customer_days"?: (number)[],"renewal_digest_day"?: number | null,"renewal_reminder_days"?: (number)[],"service_warn_days"?: number,"service_warn_km"?: number,"slug"?: string,"staff_can_change_price"?: boolean,"staff_can_edit_return_time"?: boolean,"staff_can_refund"?: boolean,"staff_can_revert"?: boolean,"staff_can_see_job_costs"?: boolean,"staff_can_waive_late_charge"?: boolean,"staff_can_write_off_credit"?: boolean,"time_step_minutes"?: number,"track_maintenance_costs"?: boolean,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"unit_blocks": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"kind": string,"note": string | null,"period": unknown,"reservation_id": string | null,"tenant_id": string,"unit_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"kind": string,"note"?: string | null,"period": unknown,"reservation_id"?: string | null,"tenant_id": string,"unit_id": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"kind"?: string,"note"?: string | null,"period"?: unknown,"reservation_id"?: string | null,"tenant_id"?: string,"unit_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "unit_blocks_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "unit_blocks_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "unit_blocks_tenant_id_reservation_id_fkey"
      columns: ["tenant_id","reservation_id"]
isOneToOne: false
      referencedRelation: "reservations"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "unit_blocks_tenant_id_unit_id_fkey"
      columns: ["tenant_id","unit_id"]
isOneToOne: false
      referencedRelation: "units"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"unit_financials": {
                  Row: {
                    "created_at": string,"currency": string,"purchase_date": string | null,"purchase_price": number | null,"purchased_from": string | null,"sale_price": number | null,"sold_at": string | null,"sold_to": string | null,"tenant_id": string,"unit_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"currency": string,"purchase_date"?: string | null,"purchase_price"?: number | null,"purchased_from"?: string | null,"sale_price"?: number | null,"sold_at"?: string | null,"sold_to"?: string | null,"tenant_id": string,"unit_id": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"currency"?: string,"purchase_date"?: string | null,"purchase_price"?: number | null,"purchased_from"?: string | null,"sale_price"?: number | null,"sold_at"?: string | null,"sold_to"?: string | null,"tenant_id"?: string,"unit_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "unit_financials_tenant_id_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "unit_financials_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "unit_financials_tenant_id_unit_id_fkey"
      columns: ["tenant_id","unit_id"]
isOneToOne: false
      referencedRelation: "units"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"unit_renewal_costs": {
                  Row: {
                    "cost": number,"currency": string,"renewal_id": string,"tenant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cost": number,"currency": string,"renewal_id": string,"tenant_id": string
                  }
                  Update: {
                    "cost"?: number,"currency"?: string,"renewal_id"?: string,"tenant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "unit_renewal_costs_tenant_id_currency_fkey"
      columns: ["tenant_id","currency"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id","currency"]
    },{
      foreignKeyName: "unit_renewal_costs_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "unit_renewal_costs_tenant_id_renewal_id_fkey"
      columns: ["tenant_id","renewal_id"]
isOneToOne: false
      referencedRelation: "unit_renewals"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"unit_renewals": {
                  Row: {
                    "created_at": string,"expires_at": string,"id": string,"kind": string,"provider": string | null,"recorded_by": string | null,"reference_no": string | null,"starts_at": string | null,"tenant_id": string,"unit_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"expires_at": string,"id"?: string,"kind": string,"provider"?: string | null,"recorded_by"?: string | null,"reference_no"?: string | null,"starts_at"?: string | null,"tenant_id": string,"unit_id": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"expires_at"?: string,"id"?: string,"kind"?: string,"provider"?: string | null,"recorded_by"?: string | null,"reference_no"?: string | null,"starts_at"?: string | null,"tenant_id"?: string,"unit_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "unit_renewals_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "unit_renewals_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "unit_renewals_tenant_id_unit_id_fkey"
      columns: ["tenant_id","unit_id"]
isOneToOne: false
      referencedRelation: "units"
      referencedColumns: ["tenant_id","id"]
    }
                  ]
                },"units": {
                  Row: {
                    "colour": string | null,"created_at": string,"current_odometer_km": number,"engine_number": string | null,"expected_back": string | null,"frame_number": string | null,"id": string,"label": string | null,"location_id": string,"model_year": number | null,"notes": string | null,"plate": string | null,"plate_pending": boolean,"problem_notes": string | null,"problem_on": string | null,"product_id": string,"product_type": string,"qr_token": string,"status": string,"tenant_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "colour"?: string | null,"created_at"?: string,"current_odometer_km"?: number,"engine_number"?: string | null,"expected_back"?: string | null,"frame_number"?: string | null,"id"?: string,"label"?: string | null,"location_id": string,"model_year"?: number | null,"notes"?: string | null,"plate"?: string | null,"plate_pending"?: boolean,"problem_notes"?: string | null,"problem_on"?: string | null,"product_id": string,"product_type"?: string,"qr_token"?: string,"status"?: string,"tenant_id": string,"updated_at"?: string
                  }
                  Update: {
                    "colour"?: string | null,"created_at"?: string,"current_odometer_km"?: number,"engine_number"?: string | null,"expected_back"?: string | null,"frame_number"?: string | null,"id"?: string,"label"?: string | null,"location_id"?: string,"model_year"?: number | null,"notes"?: string | null,"plate"?: string | null,"plate_pending"?: boolean,"problem_notes"?: string | null,"problem_on"?: string | null,"product_id"?: string,"product_type"?: string,"qr_token"?: string,"status"?: string,"tenant_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "units_tenant_id_fkey"
      columns: ["tenant_id"]
isOneToOne: false
      referencedRelation: "tenants"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "units_tenant_id_location_id_fkey"
      columns: ["tenant_id","location_id"]
isOneToOne: false
      referencedRelation: "locations"
      referencedColumns: ["tenant_id","id"]
    },{
      foreignKeyName: "units_tenant_id_product_id_type_fkey"
      columns: ["tenant_id","product_id","product_type"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["tenant_id","id","type"]
    }
                  ]
                },"users": {
                  Row: {
                    "created_at": string,"disabled_at": string | null,"email": string | null,"id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"disabled_at"?: string | null,"email"?: string | null,"id": string
                  }
                  Update: {
                    "created_at"?: string,"disabled_at"?: string | null,"email"?: string | null,"id"?: string
                  }
                  Relationships: [
                    
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "accept_team_invitation":
{ Args: { "p_invitation_id": string,"p_token": string,"p_user_id": string }; Returns: Json
                           },
"add_staff_charge":
{ Args: { "p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"add_to_order":
{ Args: { "p_order_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"add_unit_charge":
{ Args: { "p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"agreement_for_mail":
{ Args: { "p_agreement_id": string,"p_tenant_id": string }; Returns: Json
                           },
"agreement_offer":
{ Args: { "p_language"?: string,"p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"agreement_view":
{ Args: { "p_agreement_id": string,"p_tenant_id": string }; Returns: Json
                           },
"anonymise_customer":
{ Args: { "p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"archive_order":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"archive_settled_orders":
{ Args: { "p_now"?: string,"p_tenant_id"?: string }; Returns: Json
                           },
"ask_hold_step":
{ Args: { "p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"assign_order_units":
{ Args: { "p_order_id": string,"p_rental_id": string,"p_tenant_id": string,"p_unit_ids"?: (string)[] }; Returns: Json
                           },
"availability":
{ Args: { "p_items": Json,"p_tenant_id": string }; Returns: Json
                           },
"booking_canceled_mail":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"booking_inputs":
{ Args: { "p_location_id": string,"p_product_ids": (string)[],"p_tenant_id": string }; Returns: Json
                           },
"booking_mail_failed":
{ Args: { "p_order_id": string,"p_since"?: string,"p_tenant_id": string }; Returns: boolean
                           },
"booking_page_full":
{ Args: { "p_tenant_id": string }; Returns: number
                           },
"bookings_at_risk":
{ Args: { "p_order_id"?: string,"p_tenant_id": string }; Returns: Json
                           },
"can_take_payments":
{ Args: { "p_tenant_id": string }; Returns: boolean
                           },
"cancel_order":
{ Args: { "p_cancel_note"?: string,"p_cancel_reason"?: string,"p_cancelled_by"?: string,"p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"cancel_rental":
{ Args: { "p_order_id": string,"p_rental_id": string,"p_request"?: Json,"p_tenant_id": string }; Returns: Json
                           },
"canceled_orders_holding":
{ Args: { "p_tenant_id": string }; Returns: Json
                           },
"cash_close_preview":
{ Args: { "p_location_id": string,"p_tenant_id": string }; Returns: Json
                           },
"cash_out_by_kind":
{ Args: { "p_filters": Json,"p_tenant_id": string }; Returns: Json
                           },
"catalog_requests":
{ Args: Record<PropertyKey, never>; Returns: {
              "cc": number,"created_at": string,"id": string,"make": string,"model": string,"request_note": string,"requested_by_tenant_id": string,"requested_by_tenant_name": string,"slug": string,"status": Database["public"]['Enums']["catalog_status"],"transmission": Database["public"]['Enums']["transmission"],"type": Database["public"]['Enums']["bike_type"],"year_from": number,"year_to": number
            }[]
                           },
"change_late_charge":
{ Args: { "p_order_id": string,"p_rental_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"change_line_price":
{ Args: { "p_order_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"change_listing_entry":
{ Args: { "p_catalog_id": string,"p_product_id": string }; Returns: Json
                           },
"change_rental_dates":
{ Args: { "p_order_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"check_team_invitation":
{ Args: { "p_token": string }; Returns: Json
                           },
"claim_outbox_messages":
{ Args: { "p_lease_seconds"?: number,"p_limit"?: number,"p_now"?: string,"p_tenant_id"?: string }; Returns: Json
                           },
"close_cash":
{ Args: { "p_close": Json,"p_tenant_id": string }; Returns: Json
                           },
"close_expired_holds_on_orders":
{ Args: { "p_tenant_id"?: string }; Returns: Json
                           },
"close_job":
{ Args: { "p_job": Json,"p_tenant_id": string }; Returns: Json
                           },
"confirm_order":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"correct_check":
{ Args: { "p_inspection_id": string,"p_order_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"coupon_inputs":
{ Args: { "p_booking_id"?: string,"p_code": string,"p_customer_id"?: string,"p_tenant_id": string }; Returns: Json
                           },
"coupon_inputs_by_id":
{ Args: { "p_coupon_ids": (string)[],"p_customer_id"?: string,"p_tenant_id": string }; Returns: Json
                           },
"create_general_product":
{ Args: { "p_description"?: string,"p_name": string,"p_quantities"?: Json,"p_tenant_id": string,"p_track_units"?: boolean,"p_type": string }; Returns: string
                           },
"create_order":
{ Args: { "p_order": Json,"p_tenant_id": string }; Returns: Json
                           },
"create_team_invitation":
{ Args: { "p_note"?: string,"p_replaces"?: string,"p_role": Database["platform"]['Enums']["platform_role"],"p_tenant_id": string }; Returns: Json
                           },
"create_tenant":
{ Args: { "p_country": string,"p_currency": string,"p_id"?: string,"p_locale": string,"p_name": string,"p_slug": string,"p_timezone": string }; Returns: string
                           },
"currency_locked":
{ Args: { "p_tenant_id": string }; Returns: boolean
                           },
"customer_completed_rentals":
{ Args: { "p_customer_id": string,"p_tenant_id": string }; Returns: Json
                           },
"customer_duplicates":
{ Args: { "p_customer": Json,"p_tenant_id": string }; Returns: Json
                           },
"customer_list":
{ Args: { "p_filters"?: Json,"p_tenant_id": string }; Returns: Json
                           },
"customer_orders":
{ Args: { "p_customer_id": string,"p_page"?: Json,"p_tenant_id": string }; Returns: Json
                           },
"customer_view":
{ Args: { "p_customer_id": string,"p_tenant_id": string }; Returns: Json
                           },
"delete_file":
{ Args: { "p_file_id": string,"p_tenant_id": string }; Returns: Json
                           },
"delete_price_template":
{ Args: { "p_template_id": string }; Returns: undefined
                           },
"disconnect_drive":
{ Args: { "p_secret": string,"p_tenant_id": string }; Returns: Json
                           },
"disconnect_listing":
{ Args: { "p_product_id": string }; Returns: Json
                           },
"document_view":
{ Args: { "p_document_id": string,"p_tenant_id": string }; Returns: Json
                           },
"drive_connection_status":
{ Args: { "p_tenant_id": string }; Returns: Json
                           },
"edit_return_time":
{ Args: { "p_order_id": string,"p_rental_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"extend_rental":
{ Args: { "p_order_id": string,"p_rental_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"files_to_delete":
{ Args: { "p_tenant_id": string }; Returns: Json
                           },
"finish_outbox_message":
{ Args: { "p_attempt": number,"p_error"?: string,"p_id": number,"p_outcome": string,"p_retry_at"?: string }; Returns: Json
                           },
"hold_order":
{ Args: { "p_order_id": string,"p_request"?: Json,"p_tenant_id": string }; Returns: Json
                           },
"import_fleet":
{ Args: { "p_models": Json,"p_tenant_id": string,"p_units": Json }; Returns: Json
                           },
"keep_outbox_words":
{ Args: { "p_attempt": number,"p_id": number,"p_now"?: string,"p_words": Json }; Returns: Json
                           },
"late_mails":
{ Args: { "p_tenant_id": string }; Returns: Json
                           },
"list_team_invitations":
{ Args: { "p_tenant_id": string }; Returns: Json
                           },
"log_job":
{ Args: { "p_job": Json,"p_tenant_id": string }; Returns: Json
                           },
"mail_arrived":
{ Args: { "p_id": number }; Returns: Json
                           },
"mail_came_back":
{ Args: { "p_id": number,"p_lasting": boolean,"p_to": Json,"p_why": string }; Returns: Json
                           },
"make_agreement_link":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"make_missing_paper":
{ Args: { "p_payment_id": string,"p_tenant_id": string }; Returns: Json
                           },
"make_payment_link":
{ Args: { "p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"mark_agreement_checked":
{ Args: { "p_agreement_id": string,"p_tenant_id": string }; Returns: Json
                           },
"mark_footer_measured":
{ Args: { "p_footer": string,"p_tenant_id": string }; Returns: Json
                           },
"mark_printed":
{ Args: { "p_document_id": string,"p_original_again": boolean,"p_tenant_id": string }; Returns: Json
                           },
"merge_customers":
{ Args: { "p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"money_owed":
{ Args: { "p_filters": Json,"p_tenant_id": string }; Returns: Json
                           },
"move_product":
{ Args: { "p_current_order"?: (string)[],"p_place": string,"p_product_id": string,"p_target_id": string }; Returns: undefined
                           },
"move_unit":
{ Args: { "p_details"?: Json,"p_expected_bookings"?: number,"p_expected_updated_at"?: string,"p_location_id": string,"p_product_id": string,"p_tenant_id": string,"p_unit_id": string }; Returns: Json
                           },
"next_pickups":
{ Args: { "p_items": Json,"p_tenant_id": string }; Returns: Json
                           },
"open_file":
{ Args: { "p_file_id": string,"p_secret": string,"p_tenant_id": string }; Returns: Json
                           },
"open_job":
{ Args: { "p_job": Json,"p_tenant_id": string }; Returns: Json
                           },
"open_jobs":
{ Args: { "p_tenant_id": string,"p_unit_ids"?: (string)[] }; Returns: Json
                           },
"order_agreements":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"order_buyer":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"order_deposits":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"order_documents":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"order_history":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"order_list":
{ Args: { "p_filters"?: Json,"p_tenant_id": string }; Returns: Json
                           },
"order_mails":
{ Args: { "p_order_id": string,"p_since"?: string,"p_tenant_id": string }; Returns: Json
                           },
"order_money":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"order_payment_pages":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"order_view":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"overdue_alerts":
{ Args: { "p_now"?: string,"p_tenant_id": string }; Returns: Json
                           },
"papers_list":
{ Args: { "p_filters": Json,"p_tenant_id": string }; Returns: Json
                           },
"payment_link":
{ Args: { "p_link_id"?: string,"p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"pick_up":
{ Args: { "p_order_id": string,"p_request"?: Json,"p_tenant_id": string }; Returns: Json
                           },
"pickup_blockers":
{ Args: { "p_order_id": string,"p_rental_ids"?: (string)[],"p_tenant_id": string }; Returns: Json
                           },
"platform_exposure_report":
{ Args: Record<PropertyKey, never>; Returns: {
              "anon_has_any_privilege": boolean,"authenticated_can_truncate": boolean,"kind": string,"policy_count": number,"relation": string,"rls_enabled": boolean
            }[]
                           },
"platform_open_policies":
{ Args: Record<PropertyKey, never>; Returns: {
              "policy_name": string,"table_name": string
            }[]
                           },
"platform_rls_report":
{ Args: Record<PropertyKey, never>; Returns: {
              "policy_count": number,"rls_enabled": boolean,"table_name": string
            }[]
                           },
"platform_schema_access":
{ Args: Record<PropertyKey, never>; Returns: {
              "anon_usage": boolean,"default_grantees": (string)[]
            }[]
                           },
"pricing_inputs":
{ Args: { "p_product_ids": (string)[],"p_tenant_id": string }; Returns: Json
                           },
"product_orders":
{ Args: { "p_exclude_order_id"?: string,"p_from": string,"p_product_id": string,"p_tenant_id": string,"p_to": string }; Returns: Json
                           },
"product_stock":
{ Args: { "p_tenant_id": string }; Returns: {
              "available": number,"in_repair": number,"in_stock": number,"location_id": string,"lost": number,"product_id": string
            }[]
                           },
"queue_due_messages":
{ Args: { "p_now"?: string,"p_tenant_id"?: string }; Returns: Json
                           },
"queue_renewal_notifications":
{ Args: { "p_now"?: string }; Returns: number
                           },
"record_cash_collection":
{ Args: { "p_collection": Json,"p_tenant_id": string }; Returns: Json
                           },
"record_cash_expense":
{ Args: { "p_expense": Json,"p_tenant_id": string }; Returns: Json
                           },
"record_chargeback":
{ Args: { "p_chargeback": Json,"p_tenant_id": string }; Returns: Json
                           },
"record_deposit":
{ Args: { "p_deposit": Json,"p_tenant_id": string }; Returns: Json
                           },
"record_files":
{ Args: { "p_record_id": string,"p_record_kind": string,"p_tenant_id": string }; Returns: Json
                           },
"record_odometer":
{ Args: { "p_at"?: string,"p_confirm_lower"?: boolean,"p_km": number,"p_note"?: string,"p_tenant_id": string,"p_unit_id": string }; Returns: Json
                           },
"record_payment":
{ Args: { "p_payment": Json,"p_tenant_id": string }; Returns: Json
                           },
"record_refund":
{ Args: { "p_refund": Json,"p_tenant_id": string }; Returns: Json
                           },
"record_renewal":
{ Args: { "p_renewal": Json,"p_tenant_id": string }; Returns: Json
                           },
"record_reversal":
{ Args: { "p_reversal": Json,"p_tenant_id": string }; Returns: Json
                           },
"refund_order":
{ Args: { "p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"reissue_document":
{ Args: { "p_document_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"release_expired_holds":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"remove_member":
{ Args: { "p_membership_id": string }; Returns: undefined
                           },
"reopen_cash_close":
{ Args: { "p_close_id": string,"p_reason": string,"p_tenant_id": string }; Returns: Json
                           },
"report_gear_problem":
{ Args: { "p_expected_back"?: string,"p_happened_on"?: string,"p_kind": string,"p_location_id": string,"p_notes"?: string,"p_product_id": string,"p_quantity"?: number,"p_unit_ids"?: (string)[] }; Returns: Json
                           },
"reserve_order":
{ Args: { "p_order_id": string,"p_request"?: Json,"p_tenant_id": string }; Returns: Json
                           },
"reset_product_order":
{ Args: { "p_tenant_id": string }; Returns: undefined
                           },
"resolve_unit_problem":
{ Args: { "p_action": string,"p_unit_id": string }; Returns: Json
                           },
"restore_order":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"return_early":
{ Args: { "p_order_id": string,"p_rental_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"return_rental":
{ Args: { "p_order_id": string,"p_rental_id": string,"p_request"?: Json,"p_tenant_id": string }; Returns: Json
                           },
"revert_pickup":
{ Args: { "p_order_id": string,"p_rental_ids"?: (string)[],"p_tenant_id": string }; Returns: Json
                           },
"revert_return":
{ Args: { "p_order_id": string,"p_rental_id": string,"p_tenant_id": string }; Returns: Json
                           },
"review_catalog_request":
{ Args: { "p_approve": boolean,"p_catalog_id": string,"p_merge_into"?: string,"p_notes"?: string,"p_year_from"?: number,"p_year_to"?: number }; Returns: Json
                           },
"sales_cash_check":
{ Args: { "p_day": string,"p_location_id": string,"p_tenant_id": string }; Returns: Json
                           },
"sales_rows":
{ Args: { "p_cursor"?: Json,"p_filters": Json,"p_limit"?: number,"p_tenant_id": string }; Returns: Json
                           },
"sales_summary":
{ Args: { "p_filters": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_agreement_terms":
{ Args: { "p_base": number,"p_tenant_id": string,"p_texts": Json }; Returns: Json
                           },
"save_booking_rules":
{ Args: { "p_rules": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_coupon":
{ Args: { "p_coupon": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_customer":
{ Args: { "p_customer": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_document_settings":
{ Args: { "p_settings": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_drive_connection":
{ Args: { "p_account_email": string,"p_account_id": string,"p_binder": string,"p_secret": string,"p_state": string,"p_tenant_id": string,"p_token": string }; Returns: Json
                           },
"save_fleet_care_settings":
{ Args: { "p_settings": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_job":
{ Args: { "p_job": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_listing":
{ Args: { "p_product_id": string,"p_settings": Json }; Returns: Json
                           },
"save_location_hours":
{ Args: { "p_hours": Json,"p_location_id": string,"p_tenant_id": string }; Returns: Json
                           },
"save_online_booking":
{ Args: { "p_settings": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_order":
{ Args: { "p_order_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_order_buyer":
{ Args: { "p_buyer": Json,"p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"save_order_settings":
{ Args: { "p_settings": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_price_rule":
{ Args: { "p_rule": Json,"p_tenant_id": string }; Returns: string
                           },
"save_price_template":
{ Args: { "p_template": Json,"p_tenant_id": string }; Returns: string
                           },
"save_pricing_settings":
{ Args: { "p_settings": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_product_extras":
{ Args: { "p_extras": Json,"p_product_id": string,"p_tenant_id": string }; Returns: Json
                           },
"save_product_photo":
{ Args: { "p_large": string,"p_product_id": string,"p_small": string }; Returns: string
                           },
"save_product_pricing":
{ Args: { "p_product_id": string,"p_settings": Json }; Returns: Json
                           },
"save_service_schedule":
{ Args: { "p_schedule": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_service_task":
{ Args: { "p_task": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_staff_permissions":
{ Args: { "p_permissions": Json,"p_tenant_id": string }; Returns: Json
                           },
"save_tax_profile":
{ Args: { "p_profile": Json,"p_tenant_id": string }; Returns: string
                           },
"say_file_gone":
{ Args: { "p_file_id": string,"p_tenant_id": string }; Returns: Json
                           },
"send_booking_canceled":
{ Args: { "p_again"?: boolean,"p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"send_order_mail":
{ Args: { "p_order_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"service_basis":
{ Args: { "p_tenant_id": string,"p_unit_ids"?: (string)[] }; Returns: Json
                           },
"set_customer_flag":
{ Args: { "p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"set_last_done":
{ Args: { "p_above_ok"?: boolean,"p_done_on": string,"p_km": number,"p_task_id": string,"p_tenant_id": string,"p_unit_id": string }; Returns: Json
                           },
"set_member_role":
{ Args: { "p_membership_id": string,"p_role": Database["platform"]['Enums']["platform_role"] }; Returns: undefined
                           },
"set_order_deposit":
{ Args: { "p_order_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"set_stock_quantity":
{ Args: { "p_location_id": string,"p_product_id": string,"p_quantity": number }; Returns: Json
                           },
"settle_payment_red_line":
{ Args: { "p_id": string,"p_note"?: string,"p_tenant_id": string }; Returns: Json
                           },
"shop_mail_returned":
{ Args: { "p_tenant_id": string }; Returns: Json
                           },
"sign_agreement":
{ Args: { "p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"staff_charges_with_money":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"start_drive_connection":
{ Args: { "p_binder_hash": string,"p_secret": string,"p_state_hash": string,"p_tenant_id": string }; Returns: Json
                           },
"start_outbox_send":
{ Args: { "p_attempt": number,"p_id": number,"p_now"?: string }; Returns: Json
                           },
"start_upload":
{ Args: { "p_file_type": string,"p_fingerprint": string,"p_mime": string,"p_record_id": string,"p_record_kind": string,"p_secret": string,"p_sha256": string,"p_size": number,"p_tenant_id": string }; Returns: Json
                           },
"submit_product_to_catalog":
{ Args: { "p_cc"?: number,"p_make"?: string,"p_model"?: string,"p_note"?: string,"p_product_id": string,"p_transmission"?: Database["public"]['Enums']["transmission"],"p_type": Database["public"]['Enums']["bike_type"],"p_year"?: number }; Returns: string
                           },
"swap_order_coupon":
{ Args: { "p_order_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"swap_rental_unit":
{ Args: { "p_order_id": string,"p_rental_id": string,"p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"take_order_money":
{ Args: { "p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"take_public_try":
{ Args: { "p_key": string,"p_limit": number,"p_seconds": number }; Returns: boolean
                           },
"tenant_members":
{ Args: { "p_tenant_id": string }; Returns: {
              "created_at": string,"email": string,"membership_id": string,"name": string,"role": Database["platform"]['Enums']["platform_role"],"user_id": string
            }[]
                           },
"timeline":
{ Args: { "p_from": string,"p_location_id"?: string,"p_tenant_id": string,"p_to": string }; Returns: Json
                           },
"today_board":
{ Args: { "p_location_id"?: string,"p_tenant_id": string }; Returns: Json
                           },
"unarchive_order":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"undo_payment":
{ Args: { "p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"undoable_payments":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"unit_charge_target":
{ Args: { "p_tenant_id": string,"p_unit_id": string }; Returns: Json
                           },
"unit_choices":
{ Args: { "p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"unreserve_order":
{ Args: { "p_order_id": string,"p_tenant_id": string }; Returns: Json
                           },
"update_renewal":
{ Args: { "p_renewal": Json,"p_tenant_id": string }; Returns: Json
                           },
"update_unit_problem":
{ Args: { "p_expected_back"?: string,"p_happened_on": string,"p_notes"?: string,"p_unit_id": string }; Returns: Json
                           },
"void_cash_collection":
{ Args: { "p_collection_id": string,"p_reason": string,"p_tenant_id": string }; Returns: Json
                           },
"void_cash_expense":
{ Args: { "p_expense_id": string,"p_reason": string,"p_tenant_id": string }; Returns: Json
                           },
"void_job":
{ Args: { "p_job_id": string,"p_reason": string,"p_tenant_id": string }; Returns: Json
                           },
"void_staff_charge":
{ Args: { "p_request": Json,"p_tenant_id": string }; Returns: Json
                           },
"withdraw_agreement":
{ Args: { "p_agreement_id": string,"p_tenant_id": string }; Returns: Json
                           },
"withdraw_agreement_link":
{ Args: { "p_link_id": string,"p_tenant_id": string }; Returns: Json
                           },
"withdraw_payment_link":
{ Args: { "p_link_id": string,"p_tenant_id": string }; Returns: Json
                           },
"withdraw_team_invitation":
{ Args: { "p_invitation_id": string }; Returns: Json
                           },
"write_off_credit":
{ Args: { "p_note"?: string,"p_order_id": string,"p_tenant_id": string }; Returns: Json
                           }
          }
          Enums: {
            "platform_role": "owner"|"manager"|"staff"|"mechanic"|"driver"
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "admin_actions": {
                  Row: {
                    "action": string,"actor_id": string,"at": string,"detail": string | null,"id": number,"of_id": number | null,"state": string,"subject": string,"subject_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id": string,"at"?: string,"detail"?: string | null,"id"?: never,"of_id"?: number | null,"state": string,"subject": string,"subject_id"?: string | null
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string,"at"?: string,"detail"?: string | null,"id"?: never,"of_id"?: number | null,"state"?: string,"subject"?: string,"subject_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "admin_actions_of_id_fkey"
      columns: ["of_id"]
isOneToOne: true
      referencedRelation: "admin_actions"
      referencedColumns: ["id"]
    }
                  ]
                },"bike_catalog": {
                  Row: {
                    "abs": boolean | null,"cc": number,"created_at": string,"description": string | null,"id": string,"key_type": Database["public"]['Enums']["key_type"] | null,"make": string,"model": string,"request_note": string | null,"requested_by_shop_id": string | null,"requested_by_tenant_id": string | null,"review_notes": string | null,"reviewed_at": string | null,"slug": string,"specs": NonNullable<Json>,"status": Database["public"]['Enums']["catalog_status"],"stock_photo": string | null,"transmission": Database["public"]['Enums']["transmission"],"type": Database["public"]['Enums']["bike_type"],"underseat_storage": boolean | null,"updated_at": string,"usb_charger": boolean | null,"vehicle_type": string,"year_from": number | null,"year_to": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "abs"?: boolean | null,"cc": number,"created_at"?: string,"description"?: string | null,"id"?: string,"key_type"?: Database["public"]['Enums']["key_type"] | null,"make": string,"model": string,"request_note"?: string | null,"requested_by_shop_id"?: string | null,"requested_by_tenant_id"?: string | null,"review_notes"?: string | null,"reviewed_at"?: string | null,"slug"?: string,"specs"?: NonNullable<Json>,"status"?: Database["public"]['Enums']["catalog_status"],"stock_photo"?: string | null,"transmission": Database["public"]['Enums']["transmission"],"type": Database["public"]['Enums']["bike_type"],"underseat_storage"?: boolean | null,"updated_at"?: string,"usb_charger"?: boolean | null,"vehicle_type"?: string,"year_from"?: number | null,"year_to"?: number | null
                  }
                  Update: {
                    "abs"?: boolean | null,"cc"?: number,"created_at"?: string,"description"?: string | null,"id"?: string,"key_type"?: Database["public"]['Enums']["key_type"] | null,"make"?: string,"model"?: string,"request_note"?: string | null,"requested_by_shop_id"?: string | null,"requested_by_tenant_id"?: string | null,"review_notes"?: string | null,"reviewed_at"?: string | null,"slug"?: string,"specs"?: NonNullable<Json>,"status"?: Database["public"]['Enums']["catalog_status"],"stock_photo"?: string | null,"transmission"?: Database["public"]['Enums']["transmission"],"type"?: Database["public"]['Enums']["bike_type"],"underseat_storage"?: boolean | null,"updated_at"?: string,"usb_charger"?: boolean | null,"vehicle_type"?: string,"year_from"?: number | null,"year_to"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "bike_catalog_requested_by_shop_id_fkey"
      columns: ["requested_by_shop_id"]
isOneToOne: false
      referencedRelation: "shops"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bike_catalog_vehicle_type_fkey"
      columns: ["vehicle_type"]
isOneToOne: false
      referencedRelation: "vehicle_types"
      referencedColumns: ["key"]
    }
                  ]
                },"bike_model_downtime": {
                  Row: {
                    "back_on": string | null,"bike_model_id": string,"created_at": string,"id": string,"note": string | null,"units": number
                  }
                  ComputedFields: never
                  Insert: {
                    "back_on"?: string | null,"bike_model_id": string,"created_at"?: string,"id"?: string,"note"?: string | null,"units": number
                  }
                  Update: {
                    "back_on"?: string | null,"bike_model_id"?: string,"created_at"?: string,"id"?: string,"note"?: string | null,"units"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "bike_model_downtime_bike_model_id_fkey"
      columns: ["bike_model_id"]
isOneToOne: false
      referencedRelation: "bike_models"
      referencedColumns: ["id"]
    }
                  ]
                },"bike_model_policies": {
                  Row: {
                    "bike_model_id": string,"deposit_methods": (Database["public"]['Enums']["deposit_method"])[] | null,"experience_required": boolean | null,"gloves": Database["public"]['Enums']["gear_option"] | null,"helmet_types": (Database["public"]['Enums']["helmet_type"])[] | null,"helmets": number | null,"jacket": Database["public"]['Enums']["gear_option"] | null,"km_limit": number | null,"licence_required": Database["public"]['Enums']["licence_type"] | null,"medical_cover": boolean | null,"min_age": number | null,"notes": string | null,"passport": Database["public"]['Enums']["passport_policy"] | null,"phone_holder": boolean | null,"rain_gear": Database["public"]['Enums']["gear_option"] | null,"side_panniers": boolean | null,"top_box": boolean | null,"updated_at": string,"usage_area": Database["public"]['Enums']["usage_area"] | null,"usb_charger": boolean | null
                  }
                  ComputedFields: never
                  Insert: {
                    "bike_model_id": string,"deposit_methods"?: (Database["public"]['Enums']["deposit_method"])[] | null,"experience_required"?: boolean | null,"gloves"?: Database["public"]['Enums']["gear_option"] | null,"helmet_types"?: (Database["public"]['Enums']["helmet_type"])[] | null,"helmets"?: number | null,"jacket"?: Database["public"]['Enums']["gear_option"] | null,"km_limit"?: number | null,"licence_required"?: Database["public"]['Enums']["licence_type"] | null,"medical_cover"?: boolean | null,"min_age"?: number | null,"notes"?: string | null,"passport"?: Database["public"]['Enums']["passport_policy"] | null,"phone_holder"?: boolean | null,"rain_gear"?: Database["public"]['Enums']["gear_option"] | null,"side_panniers"?: boolean | null,"top_box"?: boolean | null,"updated_at"?: string,"usage_area"?: Database["public"]['Enums']["usage_area"] | null,"usb_charger"?: boolean | null
                  }
                  Update: {
                    "bike_model_id"?: string,"deposit_methods"?: (Database["public"]['Enums']["deposit_method"])[] | null,"experience_required"?: boolean | null,"gloves"?: Database["public"]['Enums']["gear_option"] | null,"helmet_types"?: (Database["public"]['Enums']["helmet_type"])[] | null,"helmets"?: number | null,"jacket"?: Database["public"]['Enums']["gear_option"] | null,"km_limit"?: number | null,"licence_required"?: Database["public"]['Enums']["licence_type"] | null,"medical_cover"?: boolean | null,"min_age"?: number | null,"notes"?: string | null,"passport"?: Database["public"]['Enums']["passport_policy"] | null,"phone_holder"?: boolean | null,"rain_gear"?: Database["public"]['Enums']["gear_option"] | null,"side_panniers"?: boolean | null,"top_box"?: boolean | null,"updated_at"?: string,"usage_area"?: Database["public"]['Enums']["usage_area"] | null,"usb_charger"?: boolean | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "bike_model_policies_bike_model_id_fkey"
      columns: ["bike_model_id"]
isOneToOne: true
      referencedRelation: "bike_models"
      referencedColumns: ["id"]
    }
                  ]
                },"bike_models": {
                  Row: {
                    "buffer_after_h": number | null,"buffer_before_h": number | null,"catalog_id": string,"created_at": string,"deposit_amount": number | null,"flagged_for_review": boolean,"id": string,"instant_qty": number,"min_days_booking": number | null,"min_days_walkin": number | null,"notice_h": number | null,"photos": (string)[],"qty": number,"ready_today_count": number,"ready_today_on": boolean,"ready_today_updated_at": string | null,"request_qty": number,"shop_id": string,"updated_at": string,"visible": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "buffer_after_h"?: number | null,"buffer_before_h"?: number | null,"catalog_id": string,"created_at"?: string,"deposit_amount"?: number | null,"flagged_for_review"?: boolean,"id"?: string,"instant_qty"?: number,"min_days_booking"?: number | null,"min_days_walkin"?: number | null,"notice_h"?: number | null,"photos"?: (string)[],"qty": number,"ready_today_count"?: number,"ready_today_on"?: boolean,"ready_today_updated_at"?: string | null,"request_qty"?: number,"shop_id": string,"updated_at"?: string,"visible"?: boolean
                  }
                  Update: {
                    "buffer_after_h"?: number | null,"buffer_before_h"?: number | null,"catalog_id"?: string,"created_at"?: string,"deposit_amount"?: number | null,"flagged_for_review"?: boolean,"id"?: string,"instant_qty"?: number,"min_days_booking"?: number | null,"min_days_walkin"?: number | null,"notice_h"?: number | null,"photos"?: (string)[],"qty"?: number,"ready_today_count"?: number,"ready_today_on"?: boolean,"ready_today_updated_at"?: string | null,"request_qty"?: number,"shop_id"?: string,"updated_at"?: string,"visible"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "bike_models_catalog_id_fkey"
      columns: ["catalog_id"]
isOneToOne: false
      referencedRelation: "bike_catalog"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bike_models_shop_id_fkey"
      columns: ["shop_id"]
isOneToOne: false
      referencedRelation: "shops"
      referencedColumns: ["id"]
    }
                  ]
                },"booking_events": {
                  Row: {
                    "actor_id": string | null,"actor_type": Database["public"]['Enums']["booking_actor"],"at": string,"booking_id": string,"data": NonNullable<Json>,"event": string,"id": number
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"actor_type": Database["public"]['Enums']["booking_actor"],"at"?: string,"booking_id": string,"data"?: NonNullable<Json>,"event": string,"id"?: never
                  }
                  Update: {
                    "actor_id"?: string | null,"actor_type"?: Database["public"]['Enums']["booking_actor"],"at"?: string,"booking_id"?: string,"data"?: NonNullable<Json>,"event"?: string,"id"?: never
                  }
                  Relationships: [
                    {
      foreignKeyName: "booking_events_actor_id_fkey"
      columns: ["actor_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "booking_events_booking_id_fkey"
      columns: ["booking_id"]
isOneToOne: false
      referencedRelation: "bookings"
      referencedColumns: ["id"]
    }
                  ]
                },"bookings": {
                  Row: {
                    "bike_model_id": string,"cancel_reason": string | null,"cancelled_by": Database["public"]['Enums']["booking_actor"] | null,"code": string,"created_at": string,"currency": string,"customer_id": string,"delivery_address": string | null,"delivery_fee": number,"delivery_location": unknown,"discount": number,"due_at_shop": number,"end_at": string,"fee": number,"id": string,"mode": Database["public"]['Enums']["booking_kind"],"paid_at": string | null,"payment_due_at": string | null,"payment_method": Database["public"]['Enums']["payment_method"] | null,"promo_id": string | null,"qty": number,"rental_after_promo": number,"rental_total": number,"request_expires_at": string | null,"shop_id": string,"start_at": string,"status": Database["public"]['Enums']["booking_status"],"stripe_customer_id": string | null,"stripe_payment_method_id": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "bike_model_id": string,"cancel_reason"?: string | null,"cancelled_by"?: Database["public"]['Enums']["booking_actor"] | null,"code": string,"created_at"?: string,"currency"?: string,"customer_id": string,"delivery_address"?: string | null,"delivery_fee"?: number,"delivery_location"?: unknown,"discount"?: number,"due_at_shop": number,"end_at": string,"fee": number,"id"?: string,"mode": Database["public"]['Enums']["booking_kind"],"paid_at"?: string | null,"payment_due_at"?: string | null,"payment_method"?: Database["public"]['Enums']["payment_method"] | null,"promo_id"?: string | null,"qty"?: number,"rental_after_promo": number,"rental_total": number,"request_expires_at"?: string | null,"shop_id": string,"start_at": string,"status": Database["public"]['Enums']["booking_status"],"stripe_customer_id"?: string | null,"stripe_payment_method_id"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "bike_model_id"?: string,"cancel_reason"?: string | null,"cancelled_by"?: Database["public"]['Enums']["booking_actor"] | null,"code"?: string,"created_at"?: string,"currency"?: string,"customer_id"?: string,"delivery_address"?: string | null,"delivery_fee"?: number,"delivery_location"?: unknown,"discount"?: number,"due_at_shop"?: number,"end_at"?: string,"fee"?: number,"id"?: string,"mode"?: Database["public"]['Enums']["booking_kind"],"paid_at"?: string | null,"payment_due_at"?: string | null,"payment_method"?: Database["public"]['Enums']["payment_method"] | null,"promo_id"?: string | null,"qty"?: number,"rental_after_promo"?: number,"rental_total"?: number,"request_expires_at"?: string | null,"shop_id"?: string,"start_at"?: string,"status"?: Database["public"]['Enums']["booking_status"],"stripe_customer_id"?: string | null,"stripe_payment_method_id"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "bookings_bike_model_id_fkey"
      columns: ["bike_model_id"]
isOneToOne: false
      referencedRelation: "bike_models"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bookings_customer_id_fkey"
      columns: ["customer_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bookings_promo_id_fkey"
      columns: ["promo_id"]
isOneToOne: false
      referencedRelation: "promotions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bookings_shop_id_fkey"
      columns: ["shop_id"]
isOneToOne: false
      referencedRelation: "shops"
      referencedColumns: ["id"]
    }
                  ]
                },"delivery_zones": {
                  Row: {
                    "fee": number,"id": string,"max_km": number,"shop_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "fee": number,"id"?: string,"max_km": number,"shop_id": string
                  }
                  Update: {
                    "fee"?: number,"id"?: string,"max_km"?: number,"shop_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "delivery_zones_shop_id_fkey"
      columns: ["shop_id"]
isOneToOne: false
      referencedRelation: "shops"
      referencedColumns: ["id"]
    }
                  ]
                },"price_days": {
                  Row: {
                    "bike_model_id": string,"day": number,"is_anchor": boolean,"is_manual": boolean,"total": number
                  }
                  ComputedFields: never
                  Insert: {
                    "bike_model_id": string,"day": number,"is_anchor"?: boolean,"is_manual"?: boolean,"total": number
                  }
                  Update: {
                    "bike_model_id"?: string,"day"?: number,"is_anchor"?: boolean,"is_manual"?: boolean,"total"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "price_days_bike_model_id_fkey"
      columns: ["bike_model_id"]
isOneToOne: false
      referencedRelation: "bike_models"
      referencedColumns: ["id"]
    }
                  ]
                },"profiles": {
                  Row: {
                    "created_at": string,"email": string | null,"id": string,"language": Database["public"]['Enums']["app_language"],"line_user_id": string | null,"name": string | null,"notify_channels": (Database["public"]['Enums']["notify_channel"])[],"role": Database["public"]['Enums']["user_role"],"updated_at": string,"whatsapp": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"email"?: string | null,"id": string,"language"?: Database["public"]['Enums']["app_language"],"line_user_id"?: string | null,"name"?: string | null,"notify_channels"?: (Database["public"]['Enums']["notify_channel"])[],"role"?: Database["public"]['Enums']["user_role"],"updated_at"?: string,"whatsapp"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"email"?: string | null,"id"?: string,"language"?: Database["public"]['Enums']["app_language"],"line_user_id"?: string | null,"name"?: string | null,"notify_channels"?: (Database["public"]['Enums']["notify_channel"])[],"role"?: Database["public"]['Enums']["user_role"],"updated_at"?: string,"whatsapp"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"promotion_models": {
                  Row: {
                    "bike_model_id": string,"promotion_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "bike_model_id": string,"promotion_id": string
                  }
                  Update: {
                    "bike_model_id"?: string,"promotion_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "promotion_models_bike_model_id_fkey"
      columns: ["bike_model_id"]
isOneToOne: false
      referencedRelation: "bike_models"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "promotion_models_promotion_id_fkey"
      columns: ["promotion_id"]
isOneToOne: false
      referencedRelation: "promotions"
      referencedColumns: ["id"]
    }
                  ]
                },"promotions": {
                  Row: {
                    "active": boolean,"all_models": boolean,"created_at": string,"end_date": string | null,"id": string,"kind": Database["public"]['Enums']["promotion_kind"],"min_days": number | null,"shop_id": string,"start_date": string | null,"updated_at": string,"value": number
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"all_models"?: boolean,"created_at"?: string,"end_date"?: string | null,"id"?: string,"kind": Database["public"]['Enums']["promotion_kind"],"min_days"?: number | null,"shop_id": string,"start_date"?: string | null,"updated_at"?: string,"value": number
                  }
                  Update: {
                    "active"?: boolean,"all_models"?: boolean,"created_at"?: string,"end_date"?: string | null,"id"?: string,"kind"?: Database["public"]['Enums']["promotion_kind"],"min_days"?: number | null,"shop_id"?: string,"start_date"?: string | null,"updated_at"?: string,"value"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "promotions_shop_id_fkey"
      columns: ["shop_id"]
isOneToOne: false
      referencedRelation: "shops"
      referencedColumns: ["id"]
    }
                  ]
                },"ranking_settings": {
                  Row: {
                    "boost": number,"cancellation": number,"distance": number,"id": boolean,"rating": number,"response": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "boost"?: number,"cancellation"?: number,"distance"?: number,"id"?: boolean,"rating"?: number,"response"?: number,"updated_at"?: string
                  }
                  Update: {
                    "boost"?: number,"cancellation"?: number,"distance"?: number,"id"?: boolean,"rating"?: number,"response"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"reviews": {
                  Row: {
                    "bike_model_id": string,"booking_id": string,"created_at": string,"hidden": boolean,"rating": number,"shop_id": string,"text": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "bike_model_id": string,"booking_id": string,"created_at"?: string,"hidden"?: boolean,"rating": number,"shop_id": string,"text"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "bike_model_id"?: string,"booking_id"?: string,"created_at"?: string,"hidden"?: boolean,"rating"?: number,"shop_id"?: string,"text"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "reviews_bike_model_id_fkey"
      columns: ["bike_model_id"]
isOneToOne: false
      referencedRelation: "bike_models"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reviews_booking_id_fkey"
      columns: ["booking_id"]
isOneToOne: true
      referencedRelation: "bookings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reviews_shop_id_fkey"
      columns: ["shop_id"]
isOneToOne: false
      referencedRelation: "shops"
      referencedColumns: ["id"]
    }
                  ]
                },"shop_closures": {
                  Row: {
                    "created_at": string,"end_date": string,"id": string,"note": string | null,"repeats_yearly": boolean,"shop_id": string,"start_date": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"end_date": string,"id"?: string,"note"?: string | null,"repeats_yearly"?: boolean,"shop_id": string,"start_date": string
                  }
                  Update: {
                    "created_at"?: string,"end_date"?: string,"id"?: string,"note"?: string | null,"repeats_yearly"?: boolean,"shop_id"?: string,"start_date"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "shop_closures_shop_id_fkey"
      columns: ["shop_id"]
isOneToOne: false
      referencedRelation: "shops"
      referencedColumns: ["id"]
    }
                  ]
                },"shop_contacts": {
                  Row: {
                    "email": string | null,"line_id": string | null,"phone": string | null,"shop_id": string,"updated_at": string,"whatsapp": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "email"?: string | null,"line_id"?: string | null,"phone"?: string | null,"shop_id": string,"updated_at"?: string,"whatsapp"?: string | null
                  }
                  Update: {
                    "email"?: string | null,"line_id"?: string | null,"phone"?: string | null,"shop_id"?: string,"updated_at"?: string,"whatsapp"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "shop_contacts_shop_id_fkey"
      columns: ["shop_id"]
isOneToOne: true
      referencedRelation: "shops"
      referencedColumns: ["id"]
    }
                  ]
                },"shop_extra_models": {
                  Row: {
                    "bike_model_id": string,"extra_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "bike_model_id": string,"extra_id": string
                  }
                  Update: {
                    "bike_model_id"?: string,"extra_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "shop_extra_models_bike_model_id_fkey"
      columns: ["bike_model_id"]
isOneToOne: false
      referencedRelation: "bike_models"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shop_extra_models_extra_id_fkey"
      columns: ["extra_id"]
isOneToOne: false
      referencedRelation: "shop_extras"
      referencedColumns: ["id"]
    }
                  ]
                },"shop_extras": {
                  Row: {
                    "active": boolean,"all_models": boolean,"created_at": string,"description": string | null,"id": string,"name": string,"price_1d": number | null,"price_30d": number | null,"price_7d": number | null,"price_kind": Database["public"]['Enums']["extra_price_kind"],"price_rental": number | null,"shop_id": string,"sort": number,"terms": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"all_models"?: boolean,"created_at"?: string,"description"?: string | null,"id"?: string,"name": string,"price_1d"?: number | null,"price_30d"?: number | null,"price_7d"?: number | null,"price_kind": Database["public"]['Enums']["extra_price_kind"],"price_rental"?: number | null,"shop_id": string,"sort"?: number,"terms"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "active"?: boolean,"all_models"?: boolean,"created_at"?: string,"description"?: string | null,"id"?: string,"name"?: string,"price_1d"?: number | null,"price_30d"?: number | null,"price_7d"?: number | null,"price_kind"?: Database["public"]['Enums']["extra_price_kind"],"price_rental"?: number | null,"shop_id"?: string,"sort"?: number,"terms"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "shop_extras_shop_id_fkey"
      columns: ["shop_id"]
isOneToOne: false
      referencedRelation: "shops"
      referencedColumns: ["id"]
    }
                  ]
                },"shop_hours": {
                  Row: {
                    "close": string,"open": string,"shop_id": string,"weekday": number
                  }
                  ComputedFields: never
                  Insert: {
                    "close": string,"open": string,"shop_id": string,"weekday": number
                  }
                  Update: {
                    "close"?: string,"open"?: string,"shop_id"?: string,"weekday"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "shop_hours_shop_id_fkey"
      columns: ["shop_id"]
isOneToOne: false
      referencedRelation: "shops"
      referencedColumns: ["id"]
    }
                  ]
                },"shop_invites": {
                  Row: {
                    "created_at": string,"created_by": string | null,"expires_at": string,"id": string,"shop_id": string,"token_hash": string,"used_at": string | null,"used_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"expires_at"?: string,"id"?: string,"shop_id": string,"token_hash": string,"used_at"?: string | null,"used_by"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"expires_at"?: string,"id"?: string,"shop_id"?: string,"token_hash"?: string,"used_at"?: string | null,"used_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "shop_invites_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shop_invites_shop_id_fkey"
      columns: ["shop_id"]
isOneToOne: false
      referencedRelation: "shops"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shop_invites_used_by_fkey"
      columns: ["used_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"shop_members": {
                  Row: {
                    "created_at": string,"role": Database["public"]['Enums']["shop_member_role"],"shop_id": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"role": Database["public"]['Enums']["shop_member_role"],"shop_id": string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"role"?: Database["public"]['Enums']["shop_member_role"],"shop_id"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "shop_members_shop_id_fkey"
      columns: ["shop_id"]
isOneToOne: false
      referencedRelation: "shops"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shop_members_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"shop_policies": {
                  Row: {
                    "deposit_amount": number | null,"deposit_methods": (Database["public"]['Enums']["deposit_method"])[],"experience_required": boolean,"gloves": Database["public"]['Enums']["gear_option"],"helmet_types": (Database["public"]['Enums']["helmet_type"])[],"helmets": number,"jacket": Database["public"]['Enums']["gear_option"],"km_limit": number,"licence_required": Database["public"]['Enums']["licence_type"],"medical_cover": boolean,"min_age": number | null,"notes": string | null,"passport": Database["public"]['Enums']["passport_policy"],"phone_holder": boolean,"rain_gear": Database["public"]['Enums']["gear_option"],"shop_id": string,"side_panniers": boolean,"top_box": boolean,"updated_at": string,"usage_area": Database["public"]['Enums']["usage_area"],"usb_charger": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "deposit_amount"?: number | null,"deposit_methods"?: (Database["public"]['Enums']["deposit_method"])[],"experience_required"?: boolean,"gloves"?: Database["public"]['Enums']["gear_option"],"helmet_types"?: (Database["public"]['Enums']["helmet_type"])[],"helmets"?: number,"jacket"?: Database["public"]['Enums']["gear_option"],"km_limit"?: number,"licence_required"?: Database["public"]['Enums']["licence_type"],"medical_cover"?: boolean,"min_age"?: number | null,"notes"?: string | null,"passport"?: Database["public"]['Enums']["passport_policy"],"phone_holder"?: boolean,"rain_gear"?: Database["public"]['Enums']["gear_option"],"shop_id": string,"side_panniers"?: boolean,"top_box"?: boolean,"updated_at"?: string,"usage_area"?: Database["public"]['Enums']["usage_area"],"usb_charger"?: boolean
                  }
                  Update: {
                    "deposit_amount"?: number | null,"deposit_methods"?: (Database["public"]['Enums']["deposit_method"])[],"experience_required"?: boolean,"gloves"?: Database["public"]['Enums']["gear_option"],"helmet_types"?: (Database["public"]['Enums']["helmet_type"])[],"helmets"?: number,"jacket"?: Database["public"]['Enums']["gear_option"],"km_limit"?: number,"licence_required"?: Database["public"]['Enums']["licence_type"],"medical_cover"?: boolean,"min_age"?: number | null,"notes"?: string | null,"passport"?: Database["public"]['Enums']["passport_policy"],"phone_holder"?: boolean,"rain_gear"?: Database["public"]['Enums']["gear_option"],"shop_id"?: string,"side_panniers"?: boolean,"top_box"?: boolean,"updated_at"?: string,"usage_area"?: Database["public"]['Enums']["usage_area"],"usb_charger"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "shop_policies_shop_id_fkey"
      columns: ["shop_id"]
isOneToOne: true
      referencedRelation: "shops"
      referencedColumns: ["id"]
    }
                  ]
                },"shops": {
                  Row: {
                    "about": string | null,"approved_at": string | null,"boost_level": Database["public"]['Enums']["boost_level"],"buffer_after_h": number,"buffer_before_h": number,"country": string,"created_at": string,"currency": string,"cutoff_minutes": number,"delivery_enabled": boolean,"delivery_radius_km": number | null,"flagged_for_review": boolean,"google_place_id": string | null,"id": string,"location": unknown,"maps_url": string | null,"min_days_booking": number,"min_days_walkin": number,"name": string,"nearest_station": string | null,"notice_h": number,"photos": (string)[],"request_window_min": number,"review_notes": string | null,"slug": string,"status": Database["public"]['Enums']["shop_status"],"submitted_at": string | null,"terms_accepted_at": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "about"?: string | null,"approved_at"?: string | null,"boost_level"?: Database["public"]['Enums']["boost_level"],"buffer_after_h"?: number,"buffer_before_h"?: number,"country"?: string,"created_at"?: string,"currency"?: string,"cutoff_minutes"?: number,"delivery_enabled"?: boolean,"delivery_radius_km"?: number | null,"flagged_for_review"?: boolean,"google_place_id"?: string | null,"id"?: string,"location"?: unknown,"maps_url"?: string | null,"min_days_booking"?: number,"min_days_walkin"?: number,"name": string,"nearest_station"?: string | null,"notice_h"?: number,"photos"?: (string)[],"request_window_min"?: number,"review_notes"?: string | null,"slug": string,"status"?: Database["public"]['Enums']["shop_status"],"submitted_at"?: string | null,"terms_accepted_at"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "about"?: string | null,"approved_at"?: string | null,"boost_level"?: Database["public"]['Enums']["boost_level"],"buffer_after_h"?: number,"buffer_before_h"?: number,"country"?: string,"created_at"?: string,"currency"?: string,"cutoff_minutes"?: number,"delivery_enabled"?: boolean,"delivery_radius_km"?: number | null,"flagged_for_review"?: boolean,"google_place_id"?: string | null,"id"?: string,"location"?: unknown,"maps_url"?: string | null,"min_days_booking"?: number,"min_days_walkin"?: number,"name"?: string,"nearest_station"?: string | null,"notice_h"?: number,"photos"?: (string)[],"request_window_min"?: number,"review_notes"?: string | null,"slug"?: string,"status"?: Database["public"]['Enums']["shop_status"],"submitted_at"?: string | null,"terms_accepted_at"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"stations": {
                  Row: {
                    "active": boolean,"created_at": string,"id": string,"lines": (string)[],"location": unknown,"name_en": string,"name_th": string | null,"osm_id": string | null,"osm_last_seen_at": string | null,"osm_missing_since": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"created_at"?: string,"id"?: string,"lines": (string)[],"location": unknown,"name_en": string,"name_th"?: string | null,"osm_id"?: string | null,"osm_last_seen_at"?: string | null,"osm_missing_since"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "active"?: boolean,"created_at"?: string,"id"?: string,"lines"?: (string)[],"location"?: unknown,"name_en"?: string,"name_th"?: string | null,"osm_id"?: string | null,"osm_last_seen_at"?: string | null,"osm_missing_since"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"vehicle_types": {
                  Row: {
                    "created_at": string,"key": string,"name": string,"spec_schema": NonNullable<Json>
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"key": string,"name": string,"spec_schema"?: NonNullable<Json>
                  }
                  Update: {
                    "created_at"?: string,"key"?: string,"name"?: string,"spec_schema"?: NonNullable<Json>
                  }
                  Relationships: [
                    
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "accept_shop_invite":
{ Args: { "p_token": string }; Returns: string
                           },
"bike_model_shop_id":
{ Args: { "p_bike_model_id": string }; Returns: string
                           },
"book_from_page":
{ Args: { "p_booking": Json,"p_secret": string,"p_shop": string }; Returns: Json
                           },
"booking_page_for_key":
{ Args: { "p_key": string,"p_secret": string,"p_shop": string }; Returns: Json
                           },
"booking_page_photo":
{ Args: { "p_secret": string,"p_shop": string,"p_size": string,"p_version": string }; Returns: string
                           },
"booking_page_standing":
{ Args: { "p_key": string,"p_secret": string,"p_shop": string }; Returns: Json
                           },
"can_use_catalog":
{ Args: { "p_catalog_id": string,"p_shop_id": string }; Returns: boolean
                           },
"create_shop":
{ Args: { "p_name": string }; Returns: string
                           },
"create_shop_invite":
{ Args: { "p_shop_id": string }; Returns: string
                           },
"drive_checked":
{ Args: { "p_folder_ids"?: Json,"p_new_token"?: string,"p_outcome": string,"p_reason"?: string,"p_root_folder_id"?: string,"p_secret": string,"p_tenant_id": string,"p_token": string }; Returns: Json
                           },
"finish_delete":
{ Args: { "p_file_id": string,"p_outcome": string,"p_problem"?: string,"p_readable_root"?: string,"p_secret": string }; Returns: Json
                           },
"finish_upload":
{ Args: { "p_file_id": string,"p_mime"?: string,"p_outcome": string,"p_parents"?: Json,"p_readable_root"?: string,"p_secret": string,"p_sha256"?: string,"p_size"?: number,"p_trashed"?: boolean }; Returns: Json
                           },
"hold_step":
{ Args: { "p_secret": string,"p_send": boolean,"p_step_id": string }; Returns: Json
                           },
"hold_step_done":
{ Args: { "p_code": string,"p_secret": string,"p_step_id": string }; Returns: Json
                           },
"is_admin":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"is_bike_model_public":
{ Args: { "p_bike_model_id": string }; Returns: boolean
                           },
"is_catalog_approved":
{ Args: { "p_catalog_id": string }; Returns: boolean
                           },
"is_shop_closed_on":
{ Args: { "p_date": string,"p_shop_id": string }; Returns: boolean
                           },
"is_shop_live":
{ Args: { "p_shop_id": string }; Returns: boolean
                           },
"is_shop_member":
{ Args: { "p_shop_id": string }; Returns: boolean
                           },
"is_shop_owner":
{ Args: { "p_shop_id": string }; Returns: boolean
                           },
"level_payment":
{ Args: { "p_asked_at": string,"p_page_id": string,"p_secret": string,"p_standing": Json }; Returns: Json
                           },
"longest_walkin":
{ Args: { "p_bike_model_id": string,"p_max_days"?: number,"p_start": string }; Returns: number
                           },
"model_numbers_readable":
{ Args: { "p_bike_model_id": string }; Returns: boolean
                           },
"model_offer":
{ Args: { "p_bike_model_id": string,"p_end": string,"p_start": string }; Returns: {
              "free": number,"mode": string
            }[]
                           },
"next_drive_check":
{ Args: { "p_secret": string,"p_tenant_id"?: string }; Returns: Json
                           },
"next_file_work":
{ Args: { "p_record_id"?: string,"p_record_kind"?: string,"p_secret": string,"p_skip_tenant_ids"?: (string)[],"p_tenant_id"?: string,"p_uploads_first"?: boolean }; Returns: Json
                           },
"open_payment_page":
{ Args: { "p_ask": Json,"p_order_id": string,"p_secret": string,"p_tenant_id": string }; Returns: Json
                           },
"payment_accounts_to_ask":
{ Args: { "p_secret": string }; Returns: Json
                           },
"payment_changes_heard":
{ Args: { "p_account_id": string,"p_refs": (string)[],"p_secret": string,"p_then"?: string,"p_until"?: string }; Returns: Json
                           },
"payment_link_look":
{ Args: { "p_address": string,"p_link_secret": string,"p_secret": string,"p_what": string }; Returns: Json
                           },
"payment_links_stale":
{ Args: { "p_limit"?: number,"p_order_id"?: string,"p_secret": string,"p_tenant_id"?: string }; Returns: Json
                           },
"payment_look":
{ Args: { "p_page_id": string,"p_secret": string }; Returns: Json
                           },
"payment_looked":
{ Args: { "p_asked_at": string,"p_never_opened"?: boolean,"p_page_id": string,"p_secret": string }; Returns: Json
                           },
"payment_not_understood":
{ Args: { "p_account"?: string,"p_asked_at"?: string,"p_page_id"?: string,"p_provider"?: string,"p_ref"?: string,"p_secret": string }; Returns: Json
                           },
"payment_page":
{ Args: { "p_page_id": string,"p_secret": string }; Returns: Json
                           },
"payment_pages_to_look_at":
{ Args: { "p_limit"?: number,"p_secret": string }; Returns: Json
                           },
"promotion_shop_id":
{ Args: { "p_promotion_id": string }; Returns: string
                           },
"rekey_passport_numbers":
{ Args: { "p_after": string,"p_key_id": string,"p_limit": number,"p_secret": string,"p_written": Json }; Returns: Json
                           },
"rental_days":
{ Args: { "p_end": string,"p_start": string }; Returns: number
                           },
"rental_price":
{ Args: { "p_bike_model_id": string,"p_days": number }; Returns: number
                           },
"repair_conflicts":
{ Args: { "p_bike_model_id": string,"p_from": string }; Returns: {
              "booking_id": string,"code": string,"end_at": string,"start_at": string
            }[]
                           },
"request_settings":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"search_offers":
{ Args: { "p_catalog_id"?: string,"p_cc_max"?: number,"p_cc_min"?: number,"p_end"?: string,"p_lat"?: number,"p_lng"?: number,"p_min_rating"?: number,"p_now"?: boolean,"p_passport_not_held"?: boolean,"p_price_max_day"?: number,"p_radius_km"?: number,"p_shop_id"?: string,"p_start"?: string,"p_transmission"?: Database["public"]['Enums']["transmission"],"p_type"?: Database["public"]['Enums']["bike_type"] }; Returns: {
              "bike_model_id": string,"boost": Database["public"]['Enums']["boost_level"],"catalog_id": string,"catalog_slug": string,"cc": number,"days": number,"deposit": number,"distance_km": number,"free_units": number,"make": string,"mode": string,"model": string,"per_day": number,"photo": string,"rating": number,"ready_today": boolean,"ready_updated_at": string,"review_count": number,"score": number,"shop_id": string,"shop_lat": number,"shop_lng": number,"shop_name": string,"shop_slug": string,"stock_photo": string,"total": number,"transmission": Database["public"]['Enums']["transmission"],"type": Database["public"]['Enums']["bike_type"],"walkin_max_days": number,"year_from": number,"year_to": number
            }[]
                           },
"set_drive_id":
{ Args: { "p_drive_file_id": string,"p_file_id": string,"p_secret": string }; Returns: Json
                           },
"shop_coordinates":
{ Args: { "p_shop_id": string }; Returns: {
              "lat": number,"lng": number
            }[]
                           },
"shop_extra_shop_id":
{ Args: { "p_extra_id": string }; Returns: string
                           },
"shop_numbers_readable":
{ Args: { "p_shop_id": string }; Returns: boolean
                           },
"shop_open_at":
{ Args: { "p_at": string,"p_shop_id": string }; Returns: boolean
                           },
"shop_readiness":
{ Args: { "p_shop_id": string }; Returns: (string)[]
                           },
"shop_stats":
{ Args: { "p_shop_id": string }; Returns: {
              "cancellation_rate": number,"rating": number,"response_rate": number,"review_count": number
            }[]
                           },
"show_agreement_link":
{ Args: { "p_address": string,"p_link": string,"p_secret": string }; Returns: Json
                           },
"show_booking_page":
{ Args: { "p_ask": Json,"p_secret": string,"p_shop": string }; Returns: Json
                           },
"sign_agreement_link":
{ Args: { "p_address": string,"p_link": string,"p_request": Json,"p_secret": string }; Returns: Json
                           },
"slugify":
{ Args: { "value": string }; Returns: string
                           },
"start_payment_page":
{ Args: { "p_page": Json,"p_secret": string,"p_tenant_id": string }; Returns: Json
                           },
"station_list":
{ Args: { "p_include_inactive"?: boolean }; Returns: {
              "active": boolean,"id": string,"lat": number,"lines": (string)[],"lng": number,"name_en": string,"name_th": string
            }[]
                           },
"stop_booking_page_payment":
{ Args: { "p_key": string,"p_secret": string,"p_shop": string }; Returns: Json
                           },
"submit_shop":
{ Args: { "p_accept_terms": boolean,"p_shop_id": string }; Returns: (string)[]
                           },
"try_uuid":
{ Args: { "value": string }; Returns: string
                           },
"units_in_repair":
{ Args: { "p_bike_model_id": string,"p_date": string }; Returns: number
                           }
          }
          Enums: {
            "app_language": "en"|"th","bike_type": "city_scooter"|"touring"|"adventure"|"sport"|"classic"|"off_road","booking_actor": "customer"|"vendor"|"admin"|"system","booking_kind": "instant"|"request"|"now","booking_status": "pending_vendor"|"declined"|"expired"|"confirmed_unpaid"|"paid"|"picked_up"|"returned"|"cancelled_customer"|"cancelled_vendor"|"cancelled_unpaid"|"no_show","boost_level": "featured"|"preferred"|"normal","catalog_status": "requested"|"approved"|"rejected","deposit_method": "cash"|"card_authorisation"|"bank_transfer","extra_price_kind": "rental"|"time","gear_option": "included"|"paid_extra"|"not_offered","helmet_type": "full_face"|"three_quarter"|"half","key_type": "keyless"|"keyed","licence_type": "none"|"car"|"motorbike"|"international_permit","notify_channel": "email"|"whatsapp","passport_policy": "held"|"copy_only","payment_method": "card"|"promptpay","promotion_kind": "pct"|"fixed"|"long_rental"|"new_customer","shop_member_role": "owner"|"staff","shop_status": "draft"|"pending"|"live"|"suspended","transmission": "automatic"|"semi_auto"|"manual","usage_area": "bangkok"|"province"|"thailand"|"cross_border","user_role": "customer"|"vendor_staff"|"admin"
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "graphql_public": {
          Enums: {
            
          }
        },"platform": {
          Enums: {
            "platform_role": ["owner", "manager", "staff", "mechanic", "driver"]
          }
        },"public": {
          Enums: {
            "app_language": ["en", "th"],"bike_type": ["city_scooter", "touring", "adventure", "sport", "classic", "off_road"],"booking_actor": ["customer", "vendor", "admin", "system"],"booking_kind": ["instant", "request", "now"],"booking_status": ["pending_vendor", "declined", "expired", "confirmed_unpaid", "paid", "picked_up", "returned", "cancelled_customer", "cancelled_vendor", "cancelled_unpaid", "no_show"],"boost_level": ["featured", "preferred", "normal"],"catalog_status": ["requested", "approved", "rejected"],"deposit_method": ["cash", "card_authorisation", "bank_transfer"],"extra_price_kind": ["rental", "time"],"gear_option": ["included", "paid_extra", "not_offered"],"helmet_type": ["full_face", "three_quarter", "half"],"key_type": ["keyless", "keyed"],"licence_type": ["none", "car", "motorbike", "international_permit"],"notify_channel": ["email", "whatsapp"],"passport_policy": ["held", "copy_only"],"payment_method": ["card", "promptpay"],"promotion_kind": ["pct", "fixed", "long_rental", "new_customer"],"shop_member_role": ["owner", "staff"],"shop_status": ["draft", "pending", "live", "suspended"],"transmission": ["automatic", "semi_auto", "manual"],"usage_area": ["bangkok", "province", "thailand", "cross_border"],"user_role": ["customer", "vendor_staff", "admin"]
          }
        }
} as const
