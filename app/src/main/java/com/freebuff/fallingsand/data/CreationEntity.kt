package com.freebuff.fallingsand.data

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "creations")
data class CreationEntity(
    @PrimaryKey val key: String,
    val name: String,
    val nameHe: String,
    val plan: String,
    val interactionsJson: String,
    val baseColor: String,
    val glow: Boolean,
    val iconSvg: String,
    val stepCode: String,
    val json: String,
    val createdAt: Long,
    val updatedAt: Long
)
