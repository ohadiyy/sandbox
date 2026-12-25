package com.freebuff.fallingsand.data

import androidx.room.Dao
import androidx.room.Query
import androidx.room.Upsert

@Dao
interface CreationDao {
    @Query("SELECT * FROM creations ORDER BY createdAt ASC")
    fun getAll(): List<CreationEntity>

    @Query("SELECT * FROM creations WHERE key = :key LIMIT 1")
    fun getByKey(key: String): CreationEntity?

    @Upsert
    fun upsert(entity: CreationEntity)

    @Query("DELETE FROM creations WHERE key = :key")
    fun deleteByKey(key: String)
}
