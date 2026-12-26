# Thai lines to review: products, stage A (13 Nov 2026)

**Question for Korn (Phase 2, stage 6, 17 Nov 2026):** "สูงสุดต่อคัน uses คัน (land vehicles); boats use ลำ. Keep คัน or use neutral wording (e.g. สูงสุดต่อยานพาหนะ)?" The strings are not changed until you answer: `Products.extras.most`, `mostCount`, `mostNone`, `mostHelp` and the History lines in the stage 6 table below.

New or changed Thai texts in `apps/platform/messages/th.json` on the branch `platform/products-stage-a`. They are Claude's translations and need a native check by Korn or BSR's admin. Correct them in `th.json` (the key is in the first column); this file can be deleted once they are approved.

**The word for "product" is สินค้า, provisional** (owner, 13 Nov 2026). It is used for things that are rented, not only sold. If another word is chosen, it is one find-and-replace of สินค้า in `th.json`; the lines that use it are all in this list or in `docs/platform/thai-review-fleet-rework.md`.

"Vehicle" stays รถ (counted in คัน) for a vehicle unit, as before. The Fleet menu entry stays รถทั้งหมด.


**Second round (13 Nov 2026, after the owner's click-through).** The create form is a kind and a product name; the make-and-model type-ahead and its texts are gone (`Fleet.what.makeModel*`, `suggestions`, `filled*`, `notKnown`, `makeHelp`, `optional`, `tip.fromList`, `tip.typed`, `Fleet.model.nameHelpNew`, `FormErrors.inPresets`, `FormErrors.requiredSpecs`, and earlier `Fleet.what.typeIt`, `useList`, `notInList`). New or changed in this round: `Fleet.what.kindLegend`, `Fleet.what.tip.text`, `Fleet.category.dirt_bike` (Dirt bike, รถวิบาก: for approval), `Fleet.model.detailsTitle`, `name`, `namePlaceholder`, `nameHelp`, `Fleet.motoMangos.submitHelp`, `categoryFirst`, `FormErrors.specs_required`.

**Third round (13 Nov 2026).** Make and model are gone from the platform's screens; the Moto Mangos panel has a new order and new texts; buffers are in hours; Fleet is one line per product. New or changed in this round: `Fleet.list`, `vehicleCounts`, `searchPlaceholder`, `Fleet.unit.modelYear` (now "Year", ปี), `modelYearHelp`, `Fleet.model.removeTitle`, `namePlaceholder`, `nameHelp`, `bufferBefore`, `bufferAfter`, `bufferHelp`, `modesHelp`, `Products.duplicate`, `Products.searchPlaceholder`, `FormErrors.invalidHours`, `specs_required`, `Fleet.motoMangos.selectFromList`, `notInList`, `submitHelp`, `submit`, `bikeYear`, `bikeYearHelp`, `listingTitle`, `listingLocked`, `list`, `Fleet.what.tip.text`, `Fleet.import.columnsHelp`, and `Admin.years`, `yearFrom`, `yearTo`, `yearsHelp` (the Moto Mangos admin page). Gone: the make, model, engine-size and transmission labels and filters, the group-by and sort texts, "Did you mean", the year range on the shop's review form.

**Fourth round (13 Nov 2026).** New or changed: `Fleet.editModel` (the pencil: "Edit product"), `Fleet.motoMangos.useChosen` ("Select"), `quantitiesTitle`, `instantHelp`, `requestHelp`, `walkinsHelp`, `Fleet.model.readyNow` (now "Walk-ins"), `Fleet.model.deleteBlocked` and `FormErrors.productHasVehicles` (the same sentence), `Fleet.model.removeTitle`. Gone: `Fleet.model.modesHelp`, `retire`, `retireConfirm`, `Fleet.motoMangos.bikesOnly`, `Products.open`.

| Key | English | Thai |
| --- | --- | --- |
| `Nav.products` | Products | สินค้า |
| `Products.title` | Products | สินค้า |
| `Products.intro` | {count, plural, =0 {No products yet} one {# product} other {# products}}: what you rent out. Each vehicle you own sits under its product. | {count, plural, =0 {ยังไม่มีสินค้า} other {สินค้า # รายการ}}: สิ่งที่ร้านให้เช่า รถแต่ละคันของร้านอยู่ภายใต้สินค้าของมัน |
| `Products.new` | New product | สินค้าใหม่ |
| `Products.empty` | Nothing here yet. Start with “New product”, then add your vehicles to it, or import them all from a CSV file on the Fleet page. | ยังไม่มีสินค้า เริ่มที่ “สินค้าใหม่” แล้วเพิ่มรถของร้านไว้ใต้สินค้านั้น หรือนำเข้าทั้งหมดจากไฟล์ CSV ที่หน้ารถทั้งหมด |
| `Products.searchLabel` | Find a product | ค้นหาสินค้า |
| `Products.show` | Show | แสดง |
| `Products.scope.current` | In use | ใช้งานอยู่ |
| `Products.scope.retired` | Retired | ปลดระวาง |
| `Products.scope.all` | Everything | ทั้งหมด |
| `Products.motoMangos` | Moto Mangos | Moto Mangos |
| `Products.list` | Products | รายการสินค้า |
| `Products.noMatch` | No product matches. Change the search or the filters. | ไม่พบสินค้าที่ตรงกัน ลองเปลี่ยนคำค้นหาหรือตัวกรอง |
| `Products.showing` | Showing {shown} of {total} | แสดง {shown} จาก {total} |
| `Products.type.vehicle` | Vehicle | ยานพาหนะ |
| `Products.type.gear` | Rental gear | อุปกรณ์ให้เช่า |
| `Products.type.sale_item` | Item for sale | สินค้าสำหรับขาย |
| `Products.type.service` | Service | บริการ |
| `Products.stock` | {count, plural, =0 {No vehicles in the fleet} one {# vehicle in the fleet} other {# vehicles in the fleet}} | {count, plural, =0 {ไม่มีรถในฟลีต} other {รถในฟลีต # คัน}} |
| `Products.stockPast` | {count} sold or retired | ขายแล้วหรือปลดระวาง {count} คัน |
| `Products.tabs.label` | Sections of this product | ส่วนต่าง ๆ ของสินค้านี้ |
| `Products.tabs.details` | Details | รายละเอียด |
| `Products.tabs.units` | Units | รถของสินค้านี้ |
| `Products.tabs.history` | History | ประวัติ |
| `Products.added` | Product saved. Add its vehicles on the Units tab. | บันทึกสินค้าแล้ว เพิ่มรถของสินค้านี้ได้ที่แท็บรถของสินค้านี้ |
| `Products.readOnly` | You can view this product but not change it. | คุณดูสินค้านี้ได้ แต่แก้ไขไม่ได้ |
| `Products.seeInFleet` | See these vehicles in Fleet | ดูรถเหล่านี้ในหน้ารถทั้งหมด |
| `Products.history.intro` | Who changed what on this product and its vehicles, newest first. | ใครเปลี่ยนอะไรในสินค้านี้และรถของสินค้านี้ เรียงจากล่าสุด |
| `Products.history.none` | No changes recorded yet. | ยังไม่มีการเปลี่ยนแปลงที่บันทึกไว้ |
| `Products.history.latest` | Showing the latest {count} changes. | แสดงการเปลี่ยนแปลงล่าสุด {count} รายการ |
| `Products.history.system` | The system | ระบบ |
| `Products.history.formerMember` | Someone no longer in the team | ผู้ที่ไม่ได้อยู่ในทีมแล้ว |
| `Products.history.on.products` | this product | สินค้านี้ |
| `Products.history.on.units` | vehicle {name} | รถ {name} |
| `Products.history.on.product_year_bands` | a year band | ช่วงปีรุ่น |
| `Products.history.action.insert` | {who} added {what} | {who} เพิ่ม{what} |
| `Products.history.action.update` | {who} changed {what} | {who} แก้ไข{what} |
| `Products.history.action.delete` | {who} deleted {what} | {who} ลบ{what} |
| `Products.history.action.clamp_booking_counts` | Booking counts were lowered on {what} because a vehicle left the fleet | จำนวนรถที่เปิดจองของ{what}ถูกปรับลด เพราะมีรถออกจากฟลีต |
| `Products.history.action.other` | {who}: {action} on {what} | {who}: {action} ที่{what} |
| `Products.history.change` | {field}: {from} → {to} | {field}: {from} → {to} |
| `Products.history.empty` | (empty) | (ว่าง) |
| `Products.history.yes` | yes | ใช่ |
| `Products.history.no` | no | ไม่ |
| `Products.history.field.name` | Name | ชื่อ |
| `Products.history.field.description` | Description | คำอธิบาย |
| `Products.history.field.categories` | Categories | หมวดหมู่ |
| `Products.history.field.deposit` | Deposit (minor units) | เงินมัดจำ (หน่วยย่อย) |
| `Products.history.field.bookable_online` | Can be booked online | จองออนไลน์ได้ |
| `Products.history.field.marketplace_listed` | Listed on Moto Mangos | ลงประกาศบน Moto Mangos |
| `Products.history.field.instant_units` | Instant units | จำนวนคันที่ยืนยันทันที |
| `Products.history.field.request_units` | Request units | จำนวนคันที่ต้องขออนุมัติ |
| `Products.history.field.ready_now` | Ready for walk-ins | พร้อมสำหรับลูกค้าหน้าร้าน |
| `Products.history.field.retired_at` | Retired | ปลดระวาง |
| `Products.history.field.plate` | Plate | ทะเบียน |
| `Products.history.field.status` | Status | สถานะ |
| `Products.history.field.current_odometer_km` | Odometer (km) | เลขไมล์ (กม.) |
| `Products.history.field.colour` | Colour | สี |
| `Products.history.field.model_year` | Model year | ปีรุ่น |
| `Products.history.field.notes` | Notes | หมายเหตุ |
| `Fleet.intro` | {units, plural, =0 {No vehicles yet} one {# vehicle} other {# vehicles}} in {models, plural, one {# product} other {# products}}. | {units, plural, =0 {ยังไม่มีรถ} other {รถ # คัน}} ใน {models, plural, other {สินค้า # รายการ}} |
| `Fleet.empty` | No vehicles yet. Add a product on the Products page, then add your vehicles to it, or import them all from a CSV file. | ยังไม่มีรถ เพิ่มสินค้าที่หน้าสินค้า แล้วเพิ่มรถของร้านไว้ใต้สินค้านั้น หรือนำเข้าทั้งหมดจากไฟล์ CSV |
| `Fleet.addUnit` | Add vehicle | เพิ่มรถ |
| `Fleet.addUnitRow` | Add vehicle | เพิ่มรถ |
| `Fleet.noUnits` | No vehicles of this product yet. | ยังไม่มีรถของสินค้านี้ |
| `Fleet.model.newTitle` | New product | สินค้าใหม่ |
| `Fleet.model.editTitle` | Product | สินค้า |
| `Fleet.model.units` | Vehicles of this product | รถของสินค้านี้ |
| `Fleet.model.delete` | Delete product | ลบสินค้า |
| `Fleet.model.deleteConfirm` | Delete this product? This can't be undone. | ลบสินค้านี้หรือไม่? ไม่สามารถย้อนกลับได้ |
| `Fleet.model.newIntro` | Something you rent out, like a Honda Click 160. Add the vehicles themselves afterwards, on the product's Units tab. | สิ่งที่ร้านให้เช่า เช่น Honda Click 160 จากนั้นเพิ่มรถแต่ละคันที่แท็บรถของสินค้านี้ |
| `Fleet.model.saveNew` | Save product | บันทึกสินค้า |
| `Fleet.model.retiredOn` | Retired on {date}. It is hidden from the Products and Fleet lists and from “Add vehicle”, and is not listed on Moto Mangos. Find it under Show: Retired. | ปลดระวางเมื่อ {date} ถูกซ่อนจากรายการสินค้า รายการรถ และจาก “เพิ่มรถ” และไม่ได้ลงประกาศบน Moto Mangos ดูได้ที่ แสดง: ปลดระวาง |
| `Fleet.model.restore` | Restore product | นำสินค้ากลับมาใช้ |
| `Fleet.model.deleteConfirmWaiting` | Delete this product? This can't be undone. Its Moto Mangos review request will be withdrawn. | ลบสินค้านี้หรือไม่ การลบไม่สามารถย้อนกลับได้ คำขอตรวจกับ Moto Mangos จะถูกถอน |
| `Fleet.unit.newTitle` | Add vehicle | เพิ่มรถ |
| `Fleet.unit.model` | Product | สินค้า |
| `Fleet.unit.makeOrModelMissing` | Product not here? Add it first | ไม่มีสินค้าที่ต้องการ? เพิ่มก่อน |
| `Fleet.unit.newIntro` | One vehicle of a product you already have. | รถหนึ่งคันของสินค้าที่ร้านมีอยู่แล้ว |
| `Fleet.unit.modelHelp` | Only your own products are listed. | แสดงเฉพาะสินค้าของร้าน |
| `Fleet.unit.noModelsYet` | Add a product first. Then come back to add the vehicles you have of it. | เพิ่มสินค้าก่อน แล้วกลับมาเพิ่มรถที่ร้านมี |
| `Fleet.import.done` | Imported {units, plural, one {# vehicle} other {# vehicles}} and {products, plural, =0 {no new products} one {# new product} other {# new products}}. | นำเข้า {units, plural, other {รถ # คัน}} และ {products, plural, =0 {ไม่มีสินค้าใหม่} other {สินค้าใหม่ # รายการ}} |
| `FormErrors.model_retired` | This product is retired. Restore it first. | สินค้านี้ปลดระวางแล้ว กรุณานำกลับมาใช้ก่อน |
| `FormErrors.model_has_active_units` | Retire or sell its vehicles first. A product can be retired once none of its vehicles is in the fleet. | ปลดระวางหรือขายรถของสินค้านี้ก่อน สินค้าจะปลดระวางได้เมื่อไม่มีรถคันใดอยู่ในฟลีตแล้ว |
| `FormErrors.ownModelExists` | You already have a product with this make and model. | ร้านมีสินค้ายี่ห้อและรุ่นนี้อยู่แล้ว |
| `Fleet.view.group.model` | Product | สินค้า |
| `Fleet.bands.intro` | How the Fleet list splits this product by model year. With none, it shows one group for all years. | วิธีที่หน้ารถทั้งหมดแบ่งสินค้านี้ตามปีของรุ่น หากไม่มี จะแสดงกลุ่มเดียวสำหรับทุกปี |
| `Fleet.what.kindLegend` | What kind of product is it? | สินค้านี้เป็นประเภทใด |
| `Fleet.category.dirt_bike` | Dirt bike | รถวิบาก |
| `Fleet.model.detailsTitle` | Product details | รายละเอียดสินค้า |
| `Fleet.model.name` | Product name | ชื่อสินค้า |
| `Fleet.motoMangos.categoryFirst` | Choose a category for this product on the Details tab, save, and then you can send it to Moto Mangos. | เลือกหมวดหมู่ของสินค้านี้ที่แท็บรายละเอียด บันทึก แล้วจึงส่งให้ Moto Mangos ได้ |
| `Fleet.list` | Vehicles by product | รถตามสินค้า |
| `Fleet.vehicleCounts` | {vehicles, plural, =0 {No vehicles} one {# vehicle} other {# vehicles}} · {available} available | {vehicles, plural, =0 {ไม่มีรถ} other {รถ # คัน}} · พร้อมใช้ {available} คัน |
| `Fleet.searchPlaceholder` | Product name, plate or frame number | ชื่อสินค้า ทะเบียน หรือเลขตัวถัง |
| `Fleet.unit.modelYear` | Year | ปี |
| `Fleet.unit.modelYearHelp` | The year of this vehicle. | ปีของรถคันนี้ |
| `Fleet.model.namePlaceholder` | e.g. Honda CB500X 2022-2024 | เช่น Honda CB500X 2022-2024 |
| `Fleet.model.nameHelp` | What you call it. Put the make, model and years in the name if you want them. No two products can have the same name. | ชื่อที่ร้านใช้เรียก ใส่ยี่ห้อ รุ่น และปีไว้ในชื่อได้หากต้องการ สินค้าสองรายการใช้ชื่อเดียวกันไม่ได้ |
| `Fleet.model.bufferBefore` | Buffer before pickup (hours) | เวลาเผื่อก่อนรับรถ (ชั่วโมง) |
| `Fleet.model.bufferAfter` | Buffer after return (hours) | เวลาเผื่อหลังคืนรถ (ชั่วโมง) |
| `Fleet.model.bufferHelp` | Decimals are fine: 0.5 is half an hour. Blank uses the shop default (set in Phase 2). | ใส่ทศนิยมได้ เช่น 0.5 คือครึ่งชั่วโมง เว้นว่างเพื่อใช้ค่าเริ่มต้นของร้าน (ตั้งค่าในเฟส 2) |
| `Products.duplicate` | Duplicate | ทำสำเนา |
| `Products.searchPlaceholder` | Product name | ชื่อสินค้า |
| `FormErrors.invalidHours` | Enter the hours as a number, like 2 or 0.5 (168 at most). | กรอกจำนวนชั่วโมงเป็นตัวเลข เช่น 2 หรือ 0.5 (ไม่เกิน 168) |
| `FormErrors.specs_required` | Give the make, model, engine size, transmission and year first. | กรุณาระบุยี่ห้อ รุ่น ขนาดเครื่องยนต์ ระบบเกียร์ และปีก่อน |
| `Fleet.motoMangos.selectFromList` | Select your make and model from the list | เลือกยี่ห้อและรุ่นของคุณจากรายการ |
| `Fleet.motoMangos.notInList` | Don’t see your bike above? Send us the details and we’ll get it added | ไม่เห็นรถของคุณด้านบน? ส่งรายละเอียดมาให้เรา แล้วเราจะเพิ่มให้ |
| `Fleet.motoMangos.submitHelp` | Give its make, model, engine size, transmission and year: all five are needed. We review it first because it is new to our list. | ระบุยี่ห้อ รุ่น ขนาดเครื่องยนต์ ระบบเกียร์ และปี ต้องมีครบทั้งห้าอย่าง เราจะตรวจก่อนเพราะยังไม่อยู่ในรายการของเรา |
| `Fleet.motoMangos.submit` | Send for review | ส่งให้ตรวจ |
| `Fleet.motoMangos.bikeYear` | Year of your bike | ปีของรถคุณ |
| `Fleet.motoMangos.bikeYearHelp` | One year, like 2023. | ปีเดียว เช่น 2023 |
| `Fleet.motoMangos.listingTitle` | Listing | การลงประกาศ |
| `Fleet.motoMangos.listingLocked` | You can switch this on once a model is selected from the list above, or your request is approved. | เปิดใช้ได้เมื่อเลือกรุ่นจากรายการด้านบนแล้ว หรือเมื่อคำขอของคุณได้รับอนุมัติ |
| `Fleet.motoMangos.list` | List this product on Moto Mangos | ลงประกาศสินค้านี้บน Moto Mangos |
| `Fleet.what.tip.text` | To put this vehicle on the Moto Mangos marketplace, save it first. Then, on its product page, select its make and model from the Moto Mangos list or send us its details. | หากต้องการลงรถคันนี้ในตลาด Moto Mangos ให้บันทึกก่อน จากนั้นที่หน้าสินค้า ให้เลือกยี่ห้อและรุ่นจากรายการของ Moto Mangos หรือส่งรายละเอียดมาให้เรา |
| `Fleet.import.columnsHelp` | “product” is required: the product’s name, as it is on your Products page. A name you don’t have yet creates the product: give “vehicle_type” (motorbike, car, atv, boat or other; blank means motorbike) and “category” (the choices are under Categories below; required for a motorbike or a car; for several, separate them with a semicolon, like “adventure; touring”). There is no make, model, engine size or transmission column: put the make, model and years in the product’s name or description if you want them. “year” is the vehicle’s own year. Leave “plate” blank for a vehicle without one yet. Dates are YYYY-MM-DD; odometer is in {unit}; purchase price is in {currency}. | ต้องมี “product”: ชื่อสินค้าตามที่อยู่ในหน้าสินค้าของร้าน ชื่อที่ร้านยังไม่มีจะสร้างสินค้าใหม่: ระบุ “vehicle_type” (motorbike, car, atv, boat หรือ other เว้นว่างหมายถึง motorbike) และ “category” (ตัวเลือกอยู่ใต้หัวข้อ หมวด ด้านล่าง บังคับสำหรับมอเตอร์ไซค์และรถยนต์ หากมีหลายหมวดให้คั่นด้วยเครื่องหมาย ; เช่น “adventure; touring”) ไม่มีคอลัมน์ยี่ห้อ รุ่น ขนาดเครื่องยนต์ หรือระบบเกียร์: ใส่ยี่ห้อ รุ่น และปีไว้ในชื่อหรือคำอธิบายของสินค้าได้หากต้องการ “year” คือปีของรถคันนั้น เว้น “plate” ว่างสำหรับรถที่ยังไม่มีทะเบียน วันที่เป็น YYYY-MM-DD เลขไมล์เป็น {unit} ราคาซื้อเป็น {currency} |
| `Admin.years` | Model years this entry covers | ปีรุ่นที่รายการนี้ครอบคลุม |
| `Admin.yearFrom` | First model year | ปีรุ่นแรก |
| `Admin.yearTo` | Last model year | ปีรุ่นสุดท้าย |
| `Admin.yearsHelp` | The shop’s own bike is a {year}. Set the range of years before you approve. | รถของร้านเป็นปี {year} กำหนดช่วงปีก่อนอนุมัติ |
| `Fleet.editModel` | Edit product | แก้ไขสินค้า |
| `Fleet.motoMangos.useChosen` | Select | เลือก |
| `Fleet.motoMangos.quantitiesTitle` | Set bike quantities per booking type | กำหนดจำนวนรถตามประเภทการจอง |
| `Fleet.motoMangos.instantHelp` | Future bookings that receive instant approval | การจองล่วงหน้าที่ได้รับการอนุมัติทันที |
| `Fleet.motoMangos.requestHelp` | Future bookings that require your approval | การจองล่วงหน้าที่ต้องรอร้านอนุมัติ |
| `Fleet.motoMangos.walkinsHelp` | Bookings that are ready for immediate pickup today (overrides the lead time) | การจองที่พร้อมรับรถได้ทันทีในวันนี้ (ไม่ใช้เวลาจองล่วงหน้า) |
| `Fleet.model.readyNow` | Walk-ins | ลูกค้าหน้าร้าน |
| `Fleet.model.deleteBlocked` | This product still has vehicles. Remove all its vehicles first. | สินค้านี้ยังมีรถอยู่ กรุณานำรถทั้งหมดออกก่อน |
| `FormErrors.productHasVehicles` | This product still has vehicles. Remove all its vehicles first. | สินค้านี้ยังมีรถอยู่ กรุณานำรถทั้งหมดออกก่อน |
| `Fleet.model.removeTitle` | Delete this product | ลบสินค้านี้ |

## Stage B: general products (13 Nov 2026)

New Thai texts on the branch `platform/products-stage-b`: the two-choice start of "New product", the General form, the list tabs, the Stock tab, the manual order, "Change model" and "Disconnect", and their error messages. Claude's translations again, for the same native check. One existing line changed: `Products.type.service` was "Service" (บริการ) and is now "Service or extra" (บริการหรือบริการเสริม).

Words to look at first, because many lines use them:

| English | Thai used | Note |
| --- | --- | --- |
| General (the tab and the choice) | ทั่วไป | Everything that is not a vehicle |
| unit, of gear | ชิ้น | A vehicle stays คัน |
| in stock | มีในสต็อก | |
| damaged | ชำรุด | Out of use for cleaning or repair |
| lost | สูญหาย | |
| label, on a unit | ป้ายชื่อ | "GoPro 3" |
| Disconnect (from Moto Mangos) | ยกเลิกการเชื่อมต่อ | |
| Change model | เปลี่ยนรุ่น | |

| Key | English | Thai |
| --- | --- | --- |
| `Products.tab.label` | Which products | กลุ่มสินค้า |
| `Products.tab.all` | All | ทั้งหมด |
| `Products.tab.vehicles` | Vehicles | ยานพาหนะ |
| `Products.tab.general` | General | ทั่วไป |
| `Products.type.service` | Service or extra | บริการหรือบริการเสริม |
| `Products.inStock` | {inStock} in stock | มีในสต็อก {inStock} |
| `Products.inStockLost` | {inStock} in stock, {lost} lost | มีในสต็อก {inStock} สูญหาย {lost} |
| `Products.noStock` | No stock: it is a service | ไม่มีสต็อก: เป็นบริการ |
| `Products.addedGeneral` | Product saved. | บันทึกสินค้าแล้ว |
| `Products.delete` | Delete product | ลบสินค้า |
| `Products.deleteTitle` | Delete this product | ลบสินค้านี้ |
| `Products.deleteConfirm` | Delete this product? This can't be undone. | ลบสินค้านี้หรือไม่? ไม่สามารถย้อนกลับได้ |
| `Products.tabs.stock` | Stock | สต็อก |
| `Products.order.up` | Move up | เลื่อนขึ้น |
| `Products.order.down` | Move down | เลื่อนลง |
| `Products.order.reset` | Reset to A–Z | รีเซ็ตเป็น A–Z |
| `Products.order.resetConfirm` | Reset to A–Z? Your own order of products is cleared, on Fleet and on the Products list. | รีเซ็ตเป็น A–Z หรือไม่? ลำดับสินค้าที่ร้านจัดไว้จะถูกล้าง ทั้งในหน้ารถทั้งหมดและหน้าสินค้า |
| `Products.order.custom` | Shown in your own order. | แสดงตามลำดับที่ร้านจัดไว้ |
| `Products.order.filtered` | Clear the search and filters to change the order. | ล้างคำค้นหาและตัวกรองก่อน จึงจะเปลี่ยนลำดับได้ |
| `Products.choice.legend` | What are you adding? | คุณกำลังเพิ่มอะไร? |
| `Products.choice.vehicle` | Vehicle | ยานพาหนะ |
| `Products.choice.vehicleHelp` | A motorbike, car, boat or anything else with its own plate and records. | มอเตอร์ไซค์ รถยนต์ เรือ หรือสิ่งอื่นที่มีทะเบียนและประวัติของตัวเอง |
| `Products.choice.general` | General | ทั่วไป |
| `Products.choice.generalHelp` | Rental gear, items for sale, services and extras. | อุปกรณ์ให้เช่า สินค้าสำหรับขาย บริการและบริการเสริม |
| `Products.general.typeLegend` | What type of product is it? | สินค้านี้เป็นประเภทใด? |
| `Products.general.typeHelp.gear` | Lent out and returned: helmets, cameras, phone holders. | ให้ยืมแล้วรับคืน: หมวกกันน็อก กล้อง ที่ยึดโทรศัพท์ |
| `Products.general.typeHelp.sale_item` | Sold, not returned: stickers, shirts, hats. | ขายขาด ไม่รับคืน: สติกเกอร์ เสื้อ หมวก |
| `Products.general.typeHelp.service` | Charged for, with no stock: cover, delivery, licence help. | คิดค่าบริการ ไม่มีสต็อก: ความคุ้มครอง การส่งรถ การช่วยเรื่องใบขับขี่ |
| `Products.general.name` | Product name | ชื่อสินค้า |
| `Products.general.nameHelp` | One product per size for now: add Helmet S, Helmet M and Helmet L as three products. | ตอนนี้ใช้หนึ่งสินค้าต่อหนึ่งขนาด: เพิ่มหมวก S หมวก M และหมวก L เป็นสามสินค้า |
| `Products.general.namePlaceholder` | e.g. Helmet M | เช่น หมวกกันน็อก M |
| `Products.general.description` | Description | คำอธิบาย |
| `Products.general.trackUnits` | Track each unit on its own | ติดตามแยกทีละชิ้น |
| `Products.general.trackUnitsHelp` | Each unit gets its own line, and a label if you want one. Leave it off to count them only. | แต่ละชิ้นมีบรรทัดของตัวเอง และตั้งป้ายชื่อได้หากต้องการ ไม่ต้องเลือกหากต้องการนับจำนวนอย่างเดียว |
| `Products.general.quantity` | Quantity | จำนวน |
| `Products.general.quantityAt` | Quantity at {location} | จำนวนที่ {location} |
| `Products.general.quantityHelp` | How many you have. You can change it later on the Stock tab. | จำนวนที่ร้านมี เปลี่ยนได้ภายหลังที่แท็บสต็อก |
| `Products.general.serviceNote` | A service has no quantity: it is always available. | บริการไม่มีจำนวน: พร้อมให้บริการเสมอ |
| `Products.general.pricesLater` | Prices come in a later stage, and selling items comes with orders. | ราคาจะมาในขั้นถัดไป และการขายสินค้าจะมาพร้อมระบบออเดอร์ |
| `Products.general.save` | Add product | เพิ่มสินค้า |
| `Products.stockTab.counts` | Stock at this location | สต็อกที่สาขานี้ |
| `Products.stockTab.inStock` | {count} in stock | มีในสต็อก {count} |
| `Products.stockTab.available` | {count} available now | พร้อมใช้ตอนนี้ {count} |
| `Products.stockTab.damaged` | {count} damaged | ชำรุด {count} |
| `Products.stockTab.lost` | {count} lost | สูญหาย {count} |
| `Products.stockTab.onHand` | {count} on hand | มีอยู่ {count} |
| `Products.stockTab.quantity` | Quantity | จำนวน |
| `Products.stockTab.quantityHelpGear` | Raising it adds units. Lowering it removes units that are free. | เพิ่มจำนวนคือเพิ่มชิ้น ลดจำนวนคือนำชิ้นที่ว่างออก |
| `Products.stockTab.quantityHelpSale` | What you have on hand now. The change is kept in the stock history. | จำนวนที่มีอยู่ตอนนี้ การเปลี่ยนแปลงจะถูกเก็บไว้ในประวัติสต็อก |
| `Products.stockTab.changeQuantity` | Change quantity | เปลี่ยนจำนวน |
| `Products.stockTab.markDamaged` | Mark damaged | ทำเครื่องหมายว่าชำรุด |
| `Products.stockTab.damagedHowMany` | How many are damaged | ชำรุดกี่ชิ้น |
| `Products.stockTab.until` | Back in use on (optional) | กลับมาใช้ได้เมื่อ (ไม่บังคับ) |
| `Products.stockTab.untilHelp` | Leave blank if you don’t know yet. Time zone: {zone}. | เว้นว่างได้หากยังไม่ทราบ เขตเวลา: {zone} |
| `Products.stockTab.backInUse` | Back in use | กลับมาใช้ได้ |
| `Products.stockTab.repairedHowMany` | How many are back in use | กลับมาใช้ได้กี่ชิ้น |
| `Products.stockTab.markLost` | Mark lost | ทำเครื่องหมายว่าสูญหาย |
| `Products.stockTab.lostHowMany` | How many are lost | สูญหายกี่ชิ้น |
| `Products.stockTab.units` | Units | รายชิ้น |
| `Products.stockTab.unit` | Unit {number} | ชิ้นที่ {number} |
| `Products.stockTab.noUnits` | No units here yet. Set the quantity to add some. | ยังไม่มีชิ้นที่นี่ ตั้งจำนวนเพื่อเพิ่ม |
| `Products.stockTab.label` | Label (optional) | ป้ายชื่อ (ไม่บังคับ) |
| `Products.stockTab.labelPlaceholder` | e.g. GoPro 3 | เช่น GoPro 3 |
| `Products.stockTab.saveLabel` | Save label | บันทึกป้ายชื่อ |
| `Products.stockTab.status.damaged` | Damaged | ชำรุด |
| `Products.stockTab.status.lost` | Lost | สูญหาย |
| `Products.stockTab.ledger` | Stock history | ประวัติสต็อก |
| `Products.stockTab.ledgerIntro` | Every change to what is on hand, newest first. | ทุกการเปลี่ยนแปลงของจำนวนที่มีอยู่ เรียงจากล่าสุด |
| `Products.stockTab.ledgerNone` | No stock recorded yet. | ยังไม่มีการบันทึกสต็อก |
| `Products.stockTab.kind.received` | Received | รับเข้า |
| `Products.stockTab.kind.adjusted` | Adjusted | ปรับยอด |
| `Products.stockTab.kind.sold` | Sold | ขาย |
| `Products.stockTab.kind.returned` | Returned | รับคืน |
| `Products.stockTab.serviceNote` | A service has no stock: it is always available. | บริการไม่มีสต็อก: พร้อมให้บริการเสมอ |
| `Products.history.introGeneral` | Who changed what on this product, newest first. | ใครเปลี่ยนอะไรในสินค้านี้ เรียงจากล่าสุด |
| `Products.history.unlabelled` | without a label | ไม่มีป้ายชื่อ |
| `Products.history.on.gearUnits` | unit {name} | ชิ้น {name} |
| `Products.history.action.stock_adjust` | {who} changed the quantity of {what} | {who} เปลี่ยนจำนวนของ{what} |
| `Products.history.action.units_damaged` | {who} marked {count} damaged on {what} | {who} ทำเครื่องหมายว่าชำรุด {count} ชิ้นใน{what} |
| `Products.history.action.units_repaired` | {who} put {count} back in use on {what} | {who} นำ {count} ชิ้นกลับมาใช้ใน{what} |
| `Products.history.action.units_lost` | {who} marked {count} lost on {what} | {who} ทำเครื่องหมายว่าสูญหาย {count} ชิ้นใน{what} |
| `Products.history.action.listing_change_model` | {who} moved {what} to another Moto Mangos list entry | {who} ย้าย{what}ไปยังรายการอื่นของ Moto Mangos |
| `Products.history.action.listing_disconnect` | {who} disconnected {what} from Moto Mangos | {who} ยกเลิกการเชื่อมต่อ{what}กับ Moto Mangos |
| `Products.history.field.quantity` | Quantity | จำนวน |
| `Products.history.field.label` | Label | ป้ายชื่อ |
| `Fleet.status.lost` | Lost | สูญหาย |
| `Fleet.motoMangos.changeModel` | Change model | เปลี่ยนรุ่น |
| `Fleet.motoMangos.changeModelHelp` | Pick the make and model this product should be listed as. Your listing and its quantities stay as they are. | เลือกยี่ห้อและรุ่นที่ต้องการให้สินค้านี้ลงประกาศ การลงประกาศและจำนวนของคุณยังคงเดิม |
| `Fleet.motoMangos.changeModelLegend` | Select the new make and model | เลือกยี่ห้อและรุ่นใหม่ |
| `Fleet.motoMangos.disconnect` | Disconnect | ยกเลิกการเชื่อมต่อ |
| `Fleet.motoMangos.disconnectHelp` | Takes this product off Moto Mangos: the listing is switched off and its place on the list is cleared. | นำสินค้านี้ออกจาก Moto Mangos: ปิดการลงประกาศและล้างรายการที่เชื่อมไว้ |
| `Fleet.motoMangos.disconnectConfirm` | Disconnect this product from Moto Mangos? Its listing is switched off and its list entry is cleared. Bookings already made stay as they are. | ยกเลิกการเชื่อมต่อสินค้านี้กับ Moto Mangos หรือไม่? การลงประกาศจะถูกปิดและรายการที่เชื่อมไว้จะถูกล้าง การจองที่มีอยู่แล้วยังคงเดิม |
| `Fleet.motoMangos.upcomingBookings` | {count, plural, one {# upcoming booking on this product’s vehicles stays} other {# upcoming bookings on this product’s vehicles stay}} exactly as booked if you change the model or disconnect. | {count, plural, other {การจองที่กำลังจะมาถึง # รายการของรถในสินค้านี้}}จะยังคงเดิมทุกอย่าง แม้คุณเปลี่ยนรุ่นหรือยกเลิกการเชื่อมต่อ |
| `FormErrors.invalidQuantity` | Enter a whole number. | กรอกจำนวนเต็ม |
| `FormErrors.units_blocked` | {count, plural, one {# unit is} other {# units are}} damaged or booked, so the quantity can’t go below {count}. | {count, plural, other {มี # ชิ้น}}ที่ชำรุดหรือถูกจองอยู่ จึงลดจำนวนให้ต่ำกว่า {count} ไม่ได้ |
| `FormErrors.notEnoughToLose` | Only {count} can be marked lost: the rest are booked. | ทำเครื่องหมายว่าสูญหายได้เพียง {count} ชิ้น ที่เหลือถูกจองอยู่ |
| `FormErrors.not_enough_free` | Only {count} are free to mark damaged. | มีเพียง {count} ชิ้นที่ว่างให้ทำเครื่องหมายว่าชำรุด |
| `FormErrors.not_enough_damaged` | Only {count} are damaged. | มีชำรุดเพียง {count} ชิ้น |
| `FormErrors.not_enough_lost` | Only {count} are lost. | มีสูญหายเพียง {count} ชิ้น |
| `FormErrors.quantity_out_of_range` | Enter a quantity from 0 to 1,000 (up to 100,000 for an item for sale). | กรอกจำนวนตั้งแต่ 0 ถึง 1,000 (สินค้าสำหรับขายได้ถึง 100,000) |
| `FormErrors.until_in_past` | Choose a time in the future. | เลือกเวลาในอนาคต |
| `FormErrors.label_needs_tracking` | Switch on “Track each unit on its own” first. | เปิด “ติดตามแยกทีละชิ้น” ก่อน |
| `FormErrors.tracked_units_have_records` | These units have purchase details, so they stay tracked one by one. | ชิ้นเหล่านี้มีข้อมูลการซื้อ จึงต้องติดตามแยกทีละชิ้นต่อไป |
| `FormErrors.stock_below_zero` | Stock can’t go below zero. | สต็อกต่ำกว่าศูนย์ไม่ได้ |
| `FormErrors.labelExists` | Another unit of this product already has that label. | มีชิ้นอื่นของสินค้านี้ใช้ป้ายชื่อนี้แล้ว |
| `FormErrors.not_on_list` | This product isn’t on the Moto Mangos list. | สินค้านี้ไม่ได้อยู่ในรายการของ Moto Mangos |
| `FormErrors.same_model` | It is already on that one. Choose a different one. | สินค้านี้ใช้รายการนั้นอยู่แล้ว กรุณาเลือกรายการอื่น |
| `FormErrors.request_pending` | Its request is still waiting for review. | คำขอยังรอการตรวจอยู่ |

### Stage B, second round: the Stock tab's states (14 Nov 2026)

After the owner's click-through. A unit of gear has three states, each under its own heading with one line of help: In use, Damaged, Lost. "Back in stock" became "Found, back in use" and "Remove for good" became "Write off"; History uses the same words. These lines replace the ones they changed in the table above (`Products.stockTab.restore`, `remove`, `removeConfirm`, `lostTitle`, `lostHelp` and `status.available` are gone).

| English | Thai used | Note |
| --- | --- | --- |
| In use | ใช้งานได้ | A unit that can be rented; the opposite of damaged or lost |
| Back in use | กลับมาใช้ได้ | A damaged unit that is ready again |
| Found, back in use | พบแล้ว กลับมาใช้ได้ | A lost unit that turned up |
| Write off | ตัดจำหน่าย | The accounting word for removing a lost item for good. Check it reads naturally for shop staff |

| Key | English | Thai |
| --- | --- | --- |
| `Products.stockTab.state.inUse.title` | In use ({count}) | ใช้งานได้ ({count}) |
| `Products.stockTab.state.inUse.help` | In use: available to rent. Mark a unit damaged while it is cleaned or repaired, or lost if it is missing. | ใช้งานได้: พร้อมให้เช่า ทำเครื่องหมายว่าชำรุดระหว่างทำความสะอาดหรือซ่อม หรือสูญหายหากหาไม่พบ |
| `Products.stockTab.state.damaged.title` | Damaged ({count}) | ชำรุด ({count}) |
| `Products.stockTab.state.damaged.help` | Damaged: not available to rent, but still counted in your stock. Mark it back in use when it is ready. | ชำรุด: ยังให้เช่าไม่ได้ แต่ยังนับอยู่ในสต็อก เมื่อพร้อมแล้วให้กด “กลับมาใช้ได้” |
| `Products.stockTab.state.lost.title` | Lost ({count}) | สูญหาย ({count}) |
| `Products.stockTab.state.lost.help` | Lost: not available to rent and not counted in your stock. Mark it found to put it back in use, or write it off to remove it permanently. | สูญหาย: ให้เช่าไม่ได้และไม่นับในสต็อก หากพบแล้วให้กด “พบแล้ว กลับมาใช้ได้” หรือตัดจำหน่ายเพื่อนำออกถาวร |
| `Products.stockTab.status.inUse` | In use | ใช้งานได้ |
| `Products.stockTab.found` | Found, back in use | พบแล้ว กลับมาใช้ได้ |
| `Products.stockTab.foundHowMany` | How many were found | พบแล้วกี่ชิ้น |
| `Products.stockTab.writeOff` | Write off | ตัดจำหน่าย |
| `Products.stockTab.writeOffHowMany` | How many to write off | ตัดจำหน่ายกี่ชิ้น |
| `Products.stockTab.writeOffConfirm` | Write off? This cannot be undone. The unit leaves this product’s stock counts for good and can’t be marked found again. The History keeps a record. | ตัดจำหน่ายหรือไม่? ไม่สามารถย้อนกลับได้ ชิ้นนี้จะออกจากยอดสต็อกของสินค้านี้ถาวร และทำเครื่องหมายว่าพบแล้วไม่ได้อีก ประวัติจะยังเก็บบันทึกไว้ |
| `Products.stockTab.lostConfirm` | Mark as lost? It is no longer available to rent or counted in your stock. An owner or manager can mark it found or write it off. | ทำเครื่องหมายว่าสูญหายหรือไม่? จะให้เช่าไม่ได้และไม่นับในสต็อกอีก เจ้าของหรือผู้จัดการทำเครื่องหมายว่าพบแล้วหรือตัดจำหน่ายได้ |
| `Products.stockTab.lostWaiting` | An owner or manager marks it found or writes it off. | เจ้าของหรือผู้จัดการเป็นผู้ทำเครื่องหมายว่าพบแล้วหรือตัดจำหน่าย |
| `Products.deleteBlocked` | This product still has stock. Set its quantity to 0, and mark any lost units found or write them off, first. | สินค้านี้ยังมีสต็อกอยู่ กรุณาตั้งจำนวนเป็น 0 และทำเครื่องหมายว่าพบแล้วหรือตัดจำหน่ายชิ้นที่สูญหายก่อน |
| `FormErrors.productHasStock` | This product still has stock. Set its quantity to 0, and mark any lost units found or write them off, first. | สินค้านี้ยังมีสต็อกอยู่ กรุณาตั้งจำนวนเป็น 0 และทำเครื่องหมายว่าพบแล้วหรือตัดจำหน่ายชิ้นที่สูญหายก่อน |
| `FormErrors.product_has_stock` | This product still has stock. Set its quantity to 0, and mark any lost units found or write them off, first. | สินค้านี้ยังมีสต็อกอยู่ กรุณาตั้งจำนวนเป็น 0 และทำเครื่องหมายว่าพบแล้วหรือตัดจำหน่ายชิ้นที่สูญหายก่อน |
| `Products.history.action.lost_restored` | {who} marked {count} found, back in use on {what} | {who} ทำเครื่องหมายว่าพบแล้ว กลับมาใช้ได้ {count} ชิ้นใน{what} |
| `Products.history.action.lost_removed` | {who} wrote off {count} on {what} | {who} ตัดจำหน่าย {count} ชิ้นใน{what} |
| `Products.history.action.unit_damaged` | {who} marked {what} damaged | {who} ทำเครื่องหมายว่า{what}ชำรุด |
| `Products.history.action.unit_repaired` | {who} put {what} back in use | {who} นำ{what}กลับมาใช้ได้ |
| `Products.history.action.unit_lost` | {who} marked {what} lost | {who} ทำเครื่องหมายว่า{what}สูญหาย |
| `Products.history.action.unit_found` | {who} marked {what} found, back in use | {who} ทำเครื่องหมายว่าพบ{what}แล้ว กลับมาใช้ได้ |
| `Products.history.action.unit_written_off` | {who} wrote off {what} | {who} ตัดจำหน่าย{what} |

### Rental gear, the stock rework (14 Nov 2026)

After the owner's testing of the Stock tab. The counts, "Change quantity", one "Report a problem" dialog and the "Out of service" list are on the Details tab; the Stock tab is one row per unit. "Damaged" became "In repair" for a unit that can come back; "Damaged for good" is removed from stock. Second round the same day, after the owner's click-through: "Write off" became "Remove from stock" on every button, in the confirmation and in the History; a note sits under each date ("For information only. It does not affect stock quantities."); the tracking hint names Product details and links to it. 89 new or changed texts. Claude's translations: they need a native check.

Words to look at first:

| English | Thai used | Note |
| --- | --- | --- |
| In repair | กำลังซ่อม | A unit being cleaned or repaired: still the shop's, not rentable for now. Was "Damaged" (ชำรุด) |
| Damaged for good | ชำรุดถาวร | Can't be repaired; the unit is removed |
| Remove from stock | นำออกจากสต็อก | The button that removes a unit for good, broken or lost. Was "Write off" (ตัดจำหน่าย), changed by the owner on 14 Nov 2026; ตัดจำหน่าย is no longer used anywhere |
| Out of service | งดใช้งาน | The heading over units in repair or lost. Check it reads naturally for gear, not only for vehicles |
| Report a problem | แจ้งปัญหา | The one button that opens the dialog |
| Date it happened | วันที่เกิดเหตุ | |
| Expected back | คาดว่าจะกลับมาใช้ได้ | The day a repair is expected to finish |

Gone with the old Stock tab: `Products.stockTab.counts`, `inStock`, `available`, `damaged`, `lost`, `quantityHelpGear`, `markDamaged`, `damagedHowMany`, `until`, `untilHelp`, `backInUse`, `repairedHowMany`, `markLost`, `lostHowMany`, `lostConfirm`, `lostWaiting`, `state.*`, `found`, `foundHowMany`, `writeOff`, `writeOffHowMany`, `writeOffConfirm`, `status.damaged`; and `FormErrors.notEnoughToLose`, `not_enough_damaged`, `not_enough_lost`.

| Key | English | Thai |
| --- | --- | --- |
| `Products.gearStock.detailsTitle` | Product details | รายละเอียดสินค้า |
| `Products.gearStock.summary` | Stock | สต็อก |
| `Products.gearStock.summaryHelp` | In stock counts units in use and in repair. Lost units are not counted. | “มีในสต็อก” นับชิ้นที่ใช้งานได้และชิ้นที่กำลังซ่อม ไม่นับชิ้นที่สูญหาย |
| `Products.gearStock.tile.inStock` | In stock | มีในสต็อก |
| `Products.gearStock.tile.available` | Available now | พร้อมใช้ตอนนี้ |
| `Products.gearStock.tile.inRepair` | In repair | กำลังซ่อม |
| `Products.gearStock.tile.lost` | Lost | สูญหาย |
| `Products.gearStock.quantityTitle` | Change quantity | เปลี่ยนจำนวน |
| `Products.gearStock.quantity` | Quantity | จำนวน |
| `Products.gearStock.quantityHelp` | Raising it adds units. Lowering it removes only free units, never ones in repair, lost or booked. | เพิ่มจำนวนคือเพิ่มชิ้น ลดจำนวนจะนำออกเฉพาะชิ้นที่ว่าง ไม่นำชิ้นที่กำลังซ่อม สูญหาย หรือถูกจองออก |
| `Products.gearStock.fewer` | One fewer | ลดหนึ่งชิ้น |
| `Products.gearStock.more` | One more | เพิ่มหนึ่งชิ้น |
| `Products.gearStock.saveQuantity` | Save quantity | บันทึกจำนวน |
| `Products.gearStock.reportTitle` | Report a problem | แจ้งปัญหา |
| `Products.gearStock.reportIntro` | For a unit that is in repair, lost, or damaged for good. | สำหรับชิ้นที่กำลังซ่อม สูญหาย หรือชำรุดถาวร |
| `Products.gearStock.reportButton` | Report a problem | แจ้งปัญหา |
| `Products.gearStock.reportNone` | No unit is in use and free right now, so there is nothing to report. | ตอนนี้ไม่มีชิ้นที่ใช้งานได้และว่างอยู่ จึงไม่มีอะไรให้แจ้ง |
| `Products.gearStock.what` | What happened | เกิดอะไรขึ้น |
| `Products.gearStock.kind.repair` | In repair | กำลังซ่อม |
| `Products.gearStock.kind.lost` | Lost | สูญหาย |
| `Products.gearStock.kind.damaged` | Damaged for good | ชำรุดถาวร |
| `Products.gearStock.kindHelp.repair` | Being cleaned or repaired. Still counted in stock, but not available to rent until it is back in use. | อยู่ระหว่างทำความสะอาดหรือซ่อม ยังนับอยู่ในสต็อก แต่ให้เช่าไม่ได้จนกว่าจะกลับมาใช้ได้ |
| `Products.gearStock.kindHelp.lost` | Missing. Not counted in stock and not available. It can be marked found later. | หาไม่พบ ไม่นับในสต็อกและให้เช่าไม่ได้ ทำเครื่องหมายว่าพบแล้วได้ภายหลัง |
| `Products.gearStock.kindHelp.damaged` | Can’t be repaired. Removed from this product for good. | ซ่อมไม่ได้ นำออกจากสินค้านี้ถาวร |
| `Products.gearStock.howMany` | How many | กี่ชิ้น |
| `Products.gearStock.howManyHelp` | {count} in use and free. | ใช้งานได้และว่างอยู่ {count} ชิ้น |
| `Products.gearStock.whichUnit` | Which unit | ชิ้นไหน |
| `Products.gearStock.happenedOn` | Date it happened | วันที่เกิดเหตุ |
| `Products.gearStock.expectedBack` | Expected back (optional) | คาดว่าจะกลับมาใช้ได้ (ไม่บังคับ) |
| `Products.gearStock.notes` | Notes (optional) | หมายเหตุ (ไม่บังคับ) |
| `Products.gearStock.submit.repair` | Mark in repair | ทำเครื่องหมายว่ากำลังซ่อม |
| `Products.gearStock.submit.lost` | Mark lost | ทำเครื่องหมายว่าสูญหาย |
| `Products.gearStock.submit.damaged` | Remove from stock | นำออกจากสต็อก |
| `Products.gearStock.outTitle` | Out of service | งดใช้งาน |
| `Products.gearStock.outIntro` | Units in repair or lost. Each can still come back. | ชิ้นที่กำลังซ่อมหรือสูญหาย ทุกชิ้นยังกลับมาใช้ได้ |
| `Products.gearStock.outNone` | Nothing is out of service. | ไม่มีชิ้นที่งดใช้งาน |
| `Products.gearStock.line.happenedOn` | Date it happened | วันที่เกิดเหตุ |
| `Products.gearStock.line.expectedBack` | Expected back | คาดว่าจะกลับมาใช้ได้ |
| `Products.gearStock.line.notes` | Notes | หมายเหตุ |
| `Products.gearStock.line.notSet` | Not set | ยังไม่ระบุ |
| `Products.gearStock.backInUse` | Back in use | กลับมาใช้ได้ |
| `Products.gearStock.found` | Found, back in use | พบแล้ว กลับมาใช้ได้ |
| `Products.gearStock.writeOffDamaged` | Remove from stock | นำออกจากสต็อก |
| `Products.gearStock.writeOff` | Remove from stock | นำออกจากสต็อก |
| `Products.gearStock.writeOffConfirm` | Remove from stock? This cannot be undone. The unit is removed from this product for good and can’t be marked found again. The History keeps a record. | นำออกจากสต็อกหรือไม่? ไม่สามารถย้อนกลับได้ ชิ้นนี้จะถูกนำออกจากสินค้านี้ถาวร และทำเครื่องหมายว่าพบแล้วไม่ได้อีก ประวัติจะยังเก็บบันทึกไว้ |
| `Products.gearStock.edit` | Edit | แก้ไข |
| `Products.gearStock.editTitle` | Edit details | แก้ไขรายละเอียด |
| `Products.gearStock.lostWaiting` | An owner or manager marks it found or removes it from stock. | เจ้าของหรือผู้จัดการเป็นผู้ทำเครื่องหมายว่าพบแล้วหรือนำออกจากสต็อก |
| `Products.gearStock.close` | Close | ปิด |
| `Products.gearStock.dateHelp` | For information only. It does not affect stock quantities. | เพื่อเป็นข้อมูลเท่านั้น ไม่มีผลต่อจำนวนสต็อก |
| `Products.stockTab.units` | Units ({count}) | รายชิ้น ({count}) |
| `Products.stockTab.unitsAt` | {location}: units ({count}) | {location}: รายชิ้น ({count}) |
| `Products.stockTab.noUnits` | No units here yet. Set the quantity on the Details tab to add some. | ยังไม่มีชิ้นที่นี่ ตั้งจำนวนในแท็บรายละเอียดเพื่อเพิ่ม |
| `Products.stockTab.untrackedHint` | These units are counted, not named. To give each one its own name or label, switch on “Track each unit on its own” under Product details, on the Details tab. | ชิ้นเหล่านี้นับเป็นจำนวน ไม่มีชื่อ หากต้องการตั้งชื่อหรือป้ายชื่อให้แต่ละชิ้น ให้เปิด “ติดตามแต่ละชิ้นแยกกัน” ในส่วนรายละเอียดสินค้า ที่แท็บรายละเอียด |
| `Products.stockTab.untrackedLink` | Open Product details | เปิดรายละเอียดสินค้า |
| `Products.stockTab.untrackedHintStaff` | These units are counted, not named. An owner or manager can switch on “Track each unit on its own” to give each one a name or label. | ชิ้นเหล่านี้นับเป็นจำนวน ไม่มีชื่อ เจ้าของหรือผู้จัดการเปิด “ติดตามแต่ละชิ้นแยกกัน” ได้ เพื่อตั้งชื่อหรือป้ายชื่อให้แต่ละชิ้น |
| `Products.stockTab.status.repair` | In repair | กำลังซ่อม |
| `Products.deleteBlocked` | This product still has stock. Set its quantity to 0, and mark any lost units found or remove them from stock, first. | สินค้านี้ยังมีสต็อกอยู่ กรุณาตั้งจำนวนเป็น 0 และทำเครื่องหมายว่าพบแล้วหรือนำออกจากสต็อกชิ้นที่สูญหายก่อน |
| `Products.history.action.units_damaged` | {who} marked {count} in repair on {what} | {who} ทำเครื่องหมายว่ากำลังซ่อม {count} ชิ้นใน{what} |
| `Products.history.action.units_repaired` | {who} marked {count} back in use on {what} | {who} ทำเครื่องหมายว่ากลับมาใช้ได้ {count} ชิ้นใน{what} |
| `Products.history.action.lost_removed` | {who} removed {count} from stock as lost on {what} | {who} นำ {count} ชิ้นออกจากสต็อกเนื่องจากสูญหายใน{what} |
| `Products.history.action.units_in_repair` | {who} marked {count} in repair on {what} | {who} ทำเครื่องหมายว่ากำลังซ่อม {count} ชิ้นใน{what} |
| `Products.history.action.units_back_in_use` | {who} marked {count} back in use on {what} | {who} ทำเครื่องหมายว่ากลับมาใช้ได้ {count} ชิ้นใน{what} |
| `Products.history.action.units_found` | {who} marked {count} found, back in use on {what} | {who} ทำเครื่องหมายว่าพบแล้ว กลับมาใช้ได้ {count} ชิ้นใน{what} |
| `Products.history.action.units_written_off_damaged` | {who} removed {count} from stock as damaged on {what} | {who} นำ {count} ชิ้นออกจากสต็อกเนื่องจากชำรุดใน{what} |
| `Products.history.action.units_written_off_lost` | {who} removed {count} from stock as lost on {what} | {who} นำ {count} ชิ้นออกจากสต็อกเนื่องจากสูญหายใน{what} |
| `Products.history.action.unit_problem_edit_repair` | {who} changed the details of a unit in repair on {what} | {who} แก้ไขรายละเอียดของชิ้นที่กำลังซ่อมใน{what} |
| `Products.history.action.unit_problem_edit_lost` | {who} changed the details of a lost unit on {what} | {who} แก้ไขรายละเอียดของชิ้นที่สูญหายใน{what} |
| `Products.history.action.unit_damaged` | {who} marked {what} in repair | {who} ทำเครื่องหมายว่า{what}กำลังซ่อม |
| `Products.history.action.unit_repaired` | {who} marked {what} back in use | {who} ทำเครื่องหมายว่า{what}กลับมาใช้ได้ |
| `Products.history.action.unit_written_off` | {who} removed {what} from stock as lost | {who} นำ{what}ออกจากสต็อกเนื่องจากสูญหาย |
| `Products.history.detail.units` | Unit: {names} | ชิ้น: {names} |
| `Products.history.detail.happenedOn` | Date it happened: {date} | วันที่เกิดเหตุ: {date} |
| `Products.history.detail.expectedBack` | Expected back: {date} | คาดว่าจะกลับมาใช้ได้: {date} |
| `Products.history.detail.notes` | Notes: {notes} | หมายเหตุ: {notes} |
| `Products.history.field.happened_on` | Date it happened | วันที่เกิดเหตุ |
| `Products.history.field.expected_back` | Expected back | คาดว่าจะกลับมาใช้ได้ |
| `FormErrors.units_blocked` | {count, plural, one {# unit is} other {# units are}} in repair or booked, so the quantity can’t go below {count}. | {count, plural, other {มี # ชิ้น}}ที่กำลังซ่อมหรือถูกจองอยู่ จึงลดจำนวนให้ต่ำกว่า {count} ไม่ได้ |
| `FormErrors.not_enough_free` | Only {count} in use and free. The rest are booked or already out of service. | มีเพียง {count} ชิ้นที่ใช้งานได้และว่างอยู่ ที่เหลือถูกจองหรืองดใช้งานอยู่แล้ว |
| `FormErrors.date_in_future` | Choose today or an earlier date. | เลือกวันนี้หรือวันก่อนหน้า |
| `FormErrors.expected_before_happened` | Choose the date it happened or a later one. | เลือกวันที่เกิดเหตุหรือวันหลังจากนั้น |
| `FormErrors.notes_too_long` | Keep the notes to 500 characters. | หมายเหตุยาวได้ไม่เกิน 500 ตัวอักษร |
| `FormErrors.unit_not_free` | This unit is booked or already out of service. | ชิ้นนี้ถูกจองอยู่หรืองดใช้งานอยู่แล้ว |
| `FormErrors.unit_not_found` | This unit is no longer here. Reload the page. | ไม่พบชิ้นนี้แล้ว กรุณาโหลดหน้าใหม่ |
| `FormErrors.not_in_repair` | This unit is no longer in repair. Reload the page. | ชิ้นนี้ไม่ได้กำลังซ่อมแล้ว กรุณาโหลดหน้าใหม่ |
| `FormErrors.not_lost` | This unit is no longer marked lost. Reload the page. | ชิ้นนี้ไม่ได้ถูกทำเครื่องหมายว่าสูญหายแล้ว กรุณาโหลดหน้าใหม่ |
| `FormErrors.not_out_of_service` | This unit is no longer out of service. Reload the page. | ชิ้นนี้ไม่ได้งดใช้งานแล้ว กรุณาโหลดหน้าใหม่ |
| `FormErrors.productHasStock` | This product still has stock. Set its quantity to 0, and mark any lost units found or remove them from stock, first. | สินค้านี้ยังมีสต็อกอยู่ กรุณาตั้งจำนวนเป็น 0 และทำเครื่องหมายว่าพบแล้วหรือนำออกจากสต็อกชิ้นที่สูญหายก่อน |
| `FormErrors.product_has_stock` | This product still has stock. Set its quantity to 0, and mark any lost units found or remove them from stock, first. | สินค้านี้ยังมีสต็อกอยู่ กรุณาตั้งจำนวนเป็น 0 และทำเครื่องหมายว่าพบแล้วหรือนำออกจากสต็อกชิ้นที่สูญหายก่อน |

## Fleet and Products lists on a phone (14 Nov 2026)

New texts on the branch `platform/lists-mobile-polish`: the sort, the filter chips, Reorder mode, and the names of the Moto Mangos mango (read aloud by screen readers and shown as a tooltip on desktop). Gone: `Products.order.custom` and `Products.order.filtered` (the line above the list that the Reorder button replaces), `Fleet.view.kind` and `Fleet.view.category` (the two dropdowns the chips replace), and `Fleet.modelFacts` (the tags' list name). “A–Z” stays A–Z in Thai because the names it sorts are mostly in Latin letters. “My order” is ลำดับของร้าน (“the shop’s order”), since the order belongs to the shop, not to one person.

| Key | English | Thai |
| --- | --- | --- |
| `Lists.sort.label` | Sort | เรียง |
| `Lists.sort.az` | A–Z | A–Z |
| `Lists.sort.type` | By type | ตามประเภท |
| `Lists.sort.mine` | My order | ลำดับของร้าน |
| `Lists.chips.label` | Filter by type | กรองตามประเภท |
| `Lists.chips.all` | All | ทั้งหมด |
| `Lists.reorder.start` | Reorder | จัดลำดับ |
| `Lists.reorder.done` | Done | เสร็จ |
| `Lists.reorder.help` | Move products up or down. Fleet and the Products list share this order. | เลื่อนสินค้าขึ้นหรือลง หน้ารถทั้งหมดและหน้าสินค้าใช้ลำดับเดียวกัน |
| `Lists.mango.listed` | On Moto Mangos | อยู่บน Moto Mangos |
| `Lists.mango.inReview` | In review for Moto Mangos | Moto Mangos กำลังตรวจ |
| `Lists.mango.needsChanges` | Moto Mangos needs changes | Moto Mangos ขอให้แก้ไข |
| `Lists.mango.notListed` | Not on Moto Mangos | ไม่อยู่บน Moto Mangos |

## Dragging to reorder (14 Nov 2026)

New texts on the branch `platform/drag-reorder`: the drag handle on each row in Reorder mode and what a screen reader is told while a row is dragged. Seven are new; `Lists.reorder.help` (the line above the list in Reorder mode) changed again on 15 Nov 2026 to the owner's own sentence after his phone test (no full stop at the end, as he wrote it). “Handle” is ที่จับ. `{name}` is the product's name, `{position}` and `{total}` are numbers (“position 2 of 6”). Space and Escape are the keys' names and stay in English. Most of these are heard, not seen: only `Lists.reorder.help` and `Lists.drag.handle` (a tooltip on desktop) appear on screen.

| Key | English | Thai |
| --- | --- | --- |
| `Lists.reorder.help` | Select and drag to move anywhere on the list, or use the arrows to move one row at a time | เลือกแล้วลากเพื่อย้ายไปที่ใดก็ได้ในรายการ หรือใช้ลูกศรเพื่อย้ายทีละแถว |
| `Lists.drag.handle` | Drag to move | ลากเพื่อย้าย |
| `Lists.drag.role` | sortable item | รายการที่จัดลำดับได้ |
| `Lists.drag.instructions` | Press Space to pick up. Then use the arrow keys to move it, Space to drop it, or Escape to cancel. | กด Space เพื่อหยิบ จากนั้นใช้ปุ่มลูกศรเพื่อย้าย กด Space เพื่อวาง หรือกด Escape เพื่อยกเลิก |
| `Lists.drag.pickedUp` | Picked up {name}. Position {position} of {total}. | หยิบ {name} แล้ว ตำแหน่งที่ {position} จาก {total} |
| `Lists.drag.movedTo` | {name}: position {position} of {total}. | {name}: ตำแหน่งที่ {position} จาก {total} |
| `Lists.drag.dropped` | {name} dropped at position {position} of {total}. | วาง {name} ที่ตำแหน่งที่ {position} จาก {total} |
| `Lists.drag.cancelled` | Move cancelled. {name} is back at position {position} of {total}. | ยกเลิกการย้าย {name} กลับไปที่ตำแหน่งที่ {position} จาก {total} |

## Products, stage C: the Moto Mangos tab (15 Nov 2026)

New or changed texts on the branch `platform/products-stage-c-tab`. The Moto Mangos panel moved from a motorbike's Details tab to its own tab, “Moto Mangos” (the brand name, the same in Thai). The two messages about counts are the owner's sentences; “units in your inventory” is คันในคลังของคุณ (“bikes in your stock”). The switch and “Connect” (เชื่อมต่อ, as in the existing ยกเลิกการเชื่อมต่อ for Disconnect) need a check first. “Lead time” is เวลาจองล่วงหน้า (“time to book ahead”). Thai has no plural, so the plural forms only carry the number.

**New or changed**

| Key | English | Thai |
| --- | --- | --- |
| `Products.tabs.motoMangos` | Moto Mangos | Moto Mangos |
| `Fleet.motoMangos.useChosen` | Connect | เชื่อมต่อ |
| `FormErrors.more_units_than_active` | Total units listed on Moto Mangos can not exceed the number of units in your inventory | จำนวนคันทั้งหมดที่ลงประกาศบน Moto Mangos ต้องไม่เกินจำนวนคันในคลังของคุณ |
| `FormErrors.more_walk_ins_than_active` | Walk-ins can not exceed the number of units in your inventory | จำนวนลูกค้าหน้าร้านต้องไม่เกินจำนวนคันในคลังของคุณ |
| `Fleet.motoMangos.switchOn` | On. The switch saves as soon as you press it. | เปิดอยู่ บันทึกทันทีที่กดสวิตช์ |
| `Fleet.motoMangos.switchOff` | Off. The switch saves as soon as you press it. | ปิดอยู่ บันทึกทันทีที่กดสวิตช์ |
| `Fleet.motoMangos.offering` | Offering {count} of {total, plural, one {# bike} other {# bikes}} for advance booking | เปิดให้จองล่วงหน้า {count} จาก {total, plural, other {# คัน}} |
| `Fleet.motoMangos.leadTime` | Lead time (hours) | เวลาจองล่วงหน้า (ชั่วโมง) |
| `Fleet.motoMangos.leadTimeHelp` | How many hours ahead a booking must be made, from 0 to 720. Leave it empty for none. | ต้องจองล่วงหน้ากี่ชั่วโมงก่อนรับรถ ตั้งแต่ 0 ถึง 720 เว้นว่างไว้หากไม่กำหนด |
| `FormErrors.leadTimeRange` | Enter whole hours from 0 to 720, or leave it empty. | ใส่จำนวนชั่วโมงเต็มตั้งแต่ 0 ถึง 720 หรือเว้นว่างไว้ |
| `Products.history.action.listing_on` | {who} switched Moto Mangos on | {who} เปิด Moto Mangos |
| `Products.history.action.listing_off` | {who} switched Moto Mangos off | {who} ปิด Moto Mangos |
| `Products.history.action.lead_time_change` | {who} changed lead time from {from} to {to, plural, one {# hour} other {# hours}} | {who} เปลี่ยนเวลาจองล่วงหน้าจาก {from} เป็น {to, plural, other {# ชั่วโมง}} |
| `Products.history.action.lead_time_set` | {who} set lead time to {to, plural, one {# hour} other {# hours}} | {who} ตั้งเวลาจองล่วงหน้าเป็น {to, plural, other {# ชั่วโมง}} |
| `Products.history.action.lead_time_clear` | {who} removed the lead time (it was {from, plural, one {# hour} other {# hours}}) | {who} ยกเลิกเวลาจองล่วงหน้า (เดิม {from, plural, other {# ชั่วโมง}}) |
| `Products.history.field.lead_time_hours` | Lead time (hours) | เวลาจองล่วงหน้า (ชั่วโมง) |
| `Fleet.motoMangos.walkinsHelp` (changed) | Bookings that are ready for immediate pickup today (overrides the lead time) | การจองที่พร้อมรับรถได้ทันทีในวันนี้ (ไม่ใช้เวลาจองล่วงหน้า) |

**Unchanged, now on the Moto Mangos tab** (listed so the whole tab can be read in one place; the review of these may already be done under stage A or B)

| Key | English | Thai |
| --- | --- | --- |
| `Fleet.motoMangos.title` | Moto Mangos | Moto Mangos |
| `Fleet.motoMangos.intro` | An online marketplace where you can list your rental bikes to be seen by renters in your area. | ตลาดออนไลน์ที่ร้านลงประกาศรถเช่าให้ผู้เช่าในพื้นที่ของคุณเห็นได้ |
| `Fleet.motoMangos.ready` | On the Moto Mangos list as {name}. | อยู่ในรายการของ Moto Mangos ในชื่อ {name} |
| `Fleet.motoMangos.list` | List this product on Moto Mangos | ลงประกาศสินค้านี้บน Moto Mangos |
| `Fleet.motoMangos.later` | Listing takes effect when Moto Mangos starts reading from this system. | การลงประกาศจะมีผลเมื่อ Moto Mangos เริ่มอ่านข้อมูลจากระบบนี้ |
| `Fleet.motoMangos.waiting` | Sent to Moto Mangos. It is waiting for review and goes live once approved; you can keep using the model meanwhile. | ส่งให้ Moto Mangos แล้ว กำลังรอตรวจ และจะขึ้นแสดงเมื่ออนุมัติ ระหว่างนี้ใช้งานรุ่นนี้ต่อได้ |
| `Fleet.motoMangos.submitTitle` | List it on Moto Mangos | ลงประกาศบน Moto Mangos |
| `Fleet.motoMangos.submit` | Send for review | ส่งให้ตรวจ |
| `Fleet.motoMangos.note` | Note for the reviewer | ข้อความถึงผู้ตรวจ |
| `Fleet.motoMangos.rejectedLinked` | Moto Mangos didn't add this model, so it can't be listed. It is still tied to that request because you have another model of your own with the same make and model, and a shop can't have two. | Moto Mangos ไม่ได้เพิ่มรุ่นนี้ จึงลงประกาศไม่ได้ รุ่นนี้ยังผูกกับคำขอนั้นอยู่ เพราะร้านมีอีกรุ่นของร้านเองที่ยี่ห้อและรุ่นเดียวกัน และร้านหนึ่งมีสองรุ่นซ้ำกันไม่ได้ |
| `Fleet.motoMangos.rejected` | Moto Mangos reviewed this model on {date} and didn't add it. | Moto Mangos ตรวจรุ่นนี้เมื่อ {date} และไม่ได้เพิ่มเข้ารายการ |
| `Fleet.motoMangos.rejectReason` | The reviewer's note: | หมายเหตุจากผู้ตรวจ: |
| `Fleet.motoMangos.rejectNoReason` | The reviewer left no note. You can change the details and send it again. | ผู้ตรวจไม่ได้เขียนหมายเหตุไว้ คุณแก้รายละเอียดแล้วส่งใหม่ได้ |
| `Fleet.motoMangos.approved` | Moto Mangos added this model to its list on {date}. | Moto Mangos เพิ่มรุ่นนี้เข้ารายการเมื่อ {date} |
| `Fleet.motoMangos.categoryFirst` | Choose a category for this product on the Details tab, save, and then you can send it to Moto Mangos. | เลือกหมวดหมู่ของสินค้านี้ที่แท็บรายละเอียด บันทึก แล้วจึงส่งให้ Moto Mangos ได้ |
| `Fleet.motoMangos.submitAgain` | Send for review again | ส่งให้ตรวจอีกครั้ง |
| `Fleet.motoMangos.nextTitle` | What to do next | ต้องทำอะไรต่อ |
| `Fleet.motoMangos.nextHelp` | Fix the details and send it for review again, or switch to a model that is already on the list. | แก้ไขรายละเอียดแล้วส่งให้ตรวจอีกครั้ง หรือเปลี่ยนไปใช้รุ่นที่อยู่ในรายการอยู่แล้ว |
| `Fleet.motoMangos.editAgain` | Edit and send again | แก้ไขแล้วส่งอีกครั้ง |
| `Fleet.motoMangos.chooseInstead` | Choose a model from the list instead | เลือกรุ่นจากรายการแทน |
| `Fleet.motoMangos.submitHelp` | Give its make, model, engine size, transmission and year: all five are needed. We review it first because it is new to our list. | ระบุยี่ห้อ รุ่น ขนาดเครื่องยนต์ ระบบเกียร์ และปี ต้องมีครบทั้งห้าอย่าง เราจะตรวจก่อนเพราะยังไม่อยู่ในรายการของเรา |
| `Fleet.motoMangos.selectFromList` | Select your make and model from the list | เลือกยี่ห้อและรุ่นของคุณจากรายการ |
| `Fleet.motoMangos.notInList` | Don’t see your bike above? Send us the details and we’ll get it added | ไม่เห็นรถของคุณด้านบน? ส่งรายละเอียดมาให้เรา แล้วเราจะเพิ่มให้ |
| `Fleet.motoMangos.bikeYear` | Year of your bike | ปีของรถคุณ |
| `Fleet.motoMangos.bikeYearHelp` | One year, like 2023. | ปีเดียว เช่น 2023 |
| `Fleet.motoMangos.listingTitle` | Listing | การลงประกาศ |
| `Fleet.motoMangos.listingLocked` | You can switch this on once a model is selected from the list above, or your request is approved. | เปิดใช้ได้เมื่อเลือกรุ่นจากรายการด้านบนแล้ว หรือเมื่อคำขอของคุณได้รับอนุมัติ |
| `Fleet.motoMangos.quantitiesTitle` | Set bike quantities per booking type | กำหนดจำนวนรถตามประเภทการจอง |
| `Fleet.motoMangos.instantHelp` | Future bookings that receive instant approval | การจองล่วงหน้าที่ได้รับการอนุมัติทันที |
| `Fleet.motoMangos.requestHelp` | Future bookings that require your approval | การจองล่วงหน้าที่ต้องรอร้านอนุมัติ |
| `Fleet.motoMangos.walkinsHelp` | Bookings that are ready for immediate pickup today (overrides the lead time) | การจองที่พร้อมรับรถได้ทันทีในวันนี้ (ไม่ใช้เวลาจองล่วงหน้า) |
| `Fleet.motoMangos.changeModel` | Change model | เปลี่ยนรุ่น |
| `Fleet.motoMangos.changeModelHelp` | Pick the make and model this product should be listed as. Your listing and its quantities stay as they are. | เลือกยี่ห้อและรุ่นที่ต้องการให้สินค้านี้ลงประกาศ การลงประกาศและจำนวนของคุณยังคงเดิม |
| `Fleet.motoMangos.changeModelLegend` | Select the new make and model | เลือกยี่ห้อและรุ่นใหม่ |
| `Fleet.motoMangos.disconnect` | Disconnect | ยกเลิกการเชื่อมต่อ |
| `Fleet.motoMangos.disconnectHelp` | Takes this product off Moto Mangos: the listing is switched off and its place on the list is cleared. | นำสินค้านี้ออกจาก Moto Mangos: ปิดการลงประกาศและล้างรายการที่เชื่อมไว้ |
| `Fleet.motoMangos.disconnectConfirm` | Disconnect this product from Moto Mangos? Its listing is switched off and its list entry is cleared. Bookings already made stay as they are. | ยกเลิกการเชื่อมต่อสินค้านี้กับ Moto Mangos หรือไม่? การลงประกาศจะถูกปิดและรายการที่เชื่อมไว้จะถูกล้าง การจองที่มีอยู่แล้วยังคงเดิม |
| `Fleet.motoMangos.upcomingBookings` | {count, plural, one {# upcoming booking on this product’s vehicles stays} other {# upcoming bookings on this product’s vehicles stay}} exactly as booked if you change the model or disconnect. | {count, plural, other {การจองที่กำลังจะมาถึง # รายการของรถในสินค้านี้}}จะยังคงเดิมทุกอย่าง แม้คุณเปลี่ยนรุ่นหรือยกเลิกการเชื่อมต่อ |
| `Fleet.model.instantUnits` | Instant units | จำนวนคันยืนยันทันที |
| `Fleet.model.requestUnits` | Request units | จำนวนคันขออนุมัติ |
| `Fleet.model.readyNow` | Walk-ins | ลูกค้าหน้าร้าน |

## Pricing, stage D5: the Pricing tab (15 Nov 2026)

Claude's translations, for Korn or BSR's admin (docs/products-redesign.md §9.12). The terms follow §9.12's provisional list: price ราคา, price list ตารางราคา, base price ราคาฐาน, multiplier ตัวคูณ, flat fee ราคาต่อช่วงเวลา, fixed price ราคาคงที่, free ฟรี, long-stay daily rate ราคาต่อวันสำหรับเช่าระยะยาว, deposit เงินมัดจำ, season ฤดูกาล, replacement value มูลค่าทดแทน.

- **Tax words are not ours to choose:** ภาษีมูลค่าเพิ่ม, รวมภาษีมูลค่าเพิ่ม and ไม่คิดภาษี are to be confirmed by Korn or the shop's accountant as the Revenue Department's wording.
- Thai has no plural: a count is one message with the number (`{count, plural, other {#}} วัน`).
- Amounts are never in a translation: `{amount}`, `{from}`, `{to}` are filled with the shop's currency in the viewer's number format.
- The six quick-entry boxes stack two to a row on a phone; the browser test checks the Thai labels fit at 375 px.

| Key | English | Thai |
| --- | --- | --- |
| `Fleet.motoMangos.noPrice` | No price by rental length yet: it won't be offered on Moto Mangos. Set one on the Pricing tab. | ยังไม่มีราคาตามระยะเวลาเช่า จึงจะไม่แสดงบน Moto Mangos ตั้งราคาได้ที่แท็บราคา |
| `Products.tabs.pricing` | Pricing | ราคา |
| `Products.history.pricing.box.daily` | daily | รายวัน |
| `Products.history.pricing.box.weekly` | weekly | รายสัปดาห์ |
| `Products.history.pricing.box.twoWeeks` | 2-week | 2 สัปดาห์ |
| `Products.history.pricing.box.threeWeeks` | 3-week | 3 สัปดาห์ |
| `Products.history.pricing.box.monthly` | monthly | รายเดือน |
| `Products.history.pricing.method.tiered` | By rental length | ตามระยะเวลาเช่า |
| `Products.history.pricing.method.per_period` | Flat fee per period | ราคาต่อช่วงเวลา |
| `Products.history.pricing.method.fixed` | Fixed price | ราคาคงที่ |
| `Products.history.pricing.method.free` | Free | ฟรี |
| `Products.history.pricing.method.none` | not priced | ยังไม่มีราคา |
| `Products.history.pricing.period.hour` | per hour | ต่อชั่วโมง |
| `Products.history.pricing.period.day` | per day | ต่อวัน |
| `Products.history.pricing.period.week` | per week | ต่อสัปดาห์ |
| `Products.history.pricing.period.month` | per month | ต่อเดือน |
| `Products.history.pricing.tax.default` | Shop default | ค่าเริ่มต้นของร้าน |
| `Products.history.pricing.tax.none` | Not taxable | ไม่คิดภาษี |
| `Products.history.pricing.tax.removed` | a removed tax profile | รายการภาษีที่ถูกลบแล้ว |
| `Products.history.pricing.line.methodSet` | {who} set how it is priced: {to} | {who} ตั้งวิธีคิดราคา: {to} |
| `Products.history.pricing.line.methodChanged` | {who} changed how it is priced from {from} to {to} | {who} เปลี่ยนวิธีคิดราคาจาก {from} เป็น {to} |
| `Products.history.pricing.line.firstPrice` | {who} set the price: daily {daily}, weekly {weekly}, 2 weeks {twoWeeks}, 3 weeks {threeWeeks}, monthly {monthly} | {who} ตั้งราคา: รายวัน {daily} รายสัปดาห์ {weekly} 2 สัปดาห์ {twoWeeks} 3 สัปดาห์ {threeWeeks} รายเดือน {monthly} |
| `Products.history.pricing.line.boxChanged` | {who} changed the {box} price from {from} to {to} | {who} เปลี่ยนราคา{box}จาก {from} เป็น {to} |
| `Products.history.pricing.line.dayChanged` | {who} changed the {days}-day price from {from} to {to} | {who} เปลี่ยนราคา {days} วันจาก {from} เป็น {to} |
| `Products.history.pricing.line.daysChanged` | {who} changed the prices of {count, plural, one {# day} other {# days}} | {who} เปลี่ยนราคา {count, plural, other {#}} วัน |
| `Products.history.pricing.line.otherDays` | {count, plural, one {# other day} other {# other days}} changed | วันอื่นเปลี่ยน {count, plural, other {#}} วัน |
| `Products.history.pricing.line.sharedListChanged` | Price list {list} changed (also used by {others, plural, one {# other product} other {# other products}}) | ตารางราคา {list} เปลี่ยน (ใช้กับสินค้าอื่นอีก {others, plural, other {#}} รายการ) |
| `Products.history.pricing.line.sharedDay` | {days, plural, one {# day} other {# days}}: {from} → {to} | {days, plural, other {#}} วัน: {from} → {to} |
| `Products.history.pricing.line.priceSet` | {who} set the price to {to} | {who} ตั้งราคาเป็น {to} |
| `Products.history.pricing.line.priceChanged` | {who} changed the price from {from} to {to} | {who} เปลี่ยนราคาจาก {from} เป็น {to} |
| `Products.history.pricing.line.priceRemoved` | {who} removed the price (it was {from}) | {who} ลบราคา (เดิม {from}) |
| `Products.history.pricing.line.pricePerSet` | {who} set the price to {to} {period} | {who} ตั้งราคาเป็น {to} {period} |
| `Products.history.pricing.line.pricePerChanged` | {who} changed the price from {from} to {to} {period} | {who} เปลี่ยนราคาจาก {from} เป็น {to} {period} |
| `Products.history.pricing.line.pricePerRemoved` | {who} removed the price (it was {from} {period}) | {who} ลบราคา (เดิม {from} {period}) |
| `Products.history.pricing.line.periodChanged` | {who} changed the period from {from} to {to} | {who} เปลี่ยนช่วงเวลาจาก {from} เป็น {to} |
| `Products.history.pricing.line.ownPrices` | {who} gave it its own prices | {who} กำหนดราคาของสินค้านี้เอง |
| `Products.history.pricing.line.ownPricesFrom` | {who} gave it its own prices (it was on {list}) | {who} กำหนดราคาของสินค้านี้เอง (เดิมใช้ {list}) |
| `Products.history.pricing.line.movedToList` | {who} moved it to the shared price list {list} | {who} ย้ายไปใช้ตารางราคา {list} |
| `Products.history.pricing.line.movedToListBase` | {who} moved it to the shared price list {list} with a base price of {base} | {who} ย้ายไปใช้ตารางราคา {list} ราคาฐาน {base} |
| `Products.history.pricing.line.baseSet` | {who} set the base price to {to} | {who} ตั้งราคาฐานเป็น {to} |
| `Products.history.pricing.line.baseChanged` | {who} changed the base price from {from} to {to} | {who} เปลี่ยนราคาฐานจาก {from} เป็น {to} |
| `Products.history.pricing.line.baseRemoved` | {who} removed the base price (it was {from}) | {who} ลบราคาฐาน (เดิม {from}) |
| `Products.history.pricing.line.longStaySet` | {who} set the long-stay daily rate to {to} | {who} ตั้งราคาต่อวันสำหรับเช่าระยะยาวเป็น {to} |
| `Products.history.pricing.line.longStayChanged` | {who} changed the long-stay daily rate from {from} to {to} | {who} เปลี่ยนราคาต่อวันสำหรับเช่าระยะยาวจาก {from} เป็น {to} |
| `Products.history.pricing.line.longStayRemoved` | {who} removed the long-stay daily rate (it was {from}) | {who} ลบราคาต่อวันสำหรับเช่าระยะยาว (เดิม {from}) |
| `Products.history.pricing.line.hourlySet` | {who} set the hourly price to {to} | {who} ตั้งราคารายชั่วโมงเป็น {to} |
| `Products.history.pricing.line.hourlyChanged` | {who} changed the hourly price from {from} to {to} | {who} เปลี่ยนราคารายชั่วโมงจาก {from} เป็น {to} |
| `Products.history.pricing.line.hourlyRemoved` | {who} removed the hourly price (it was {from}) | {who} ลบราคารายชั่วโมง (เดิม {from}) |
| `Products.history.pricing.line.depositSet` | {who} set the deposit to {to} | {who} ตั้งเงินมัดจำเป็น {to} |
| `Products.history.pricing.line.depositChanged` | {who} changed the deposit from {from} to {to} | {who} เปลี่ยนเงินมัดจำจาก {from} เป็น {to} |
| `Products.history.pricing.line.depositRemoved` | {who} removed the deposit (it was {from}) | {who} ลบเงินมัดจำ (เดิม {from}) |
| `Products.history.pricing.line.replacementSet` | {who} set the replacement value to {to} | {who} ตั้งมูลค่าทดแทนเป็น {to} |
| `Products.history.pricing.line.replacementChanged` | {who} changed the replacement value from {from} to {to} | {who} เปลี่ยนมูลค่าทดแทนจาก {from} เป็น {to} |
| `Products.history.pricing.line.replacementRemoved` | {who} removed the replacement value (it was {from}) | {who} ลบมูลค่าทดแทน (เดิม {from}) |
| `Products.history.pricing.line.taxChanged` | {who} changed tax from {from} to {to} | {who} เปลี่ยนภาษีจาก {from} เป็น {to} |
| `Products.priceLists` | Price lists | ตารางราคา |
| `Products.price.perDay` | {amount} / day | {amount} / วัน |
| `Products.price.per_hour` | {amount} / hour | {amount} / ชั่วโมง |
| `Products.price.per_day` | {amount} / day | {amount} / วัน |
| `Products.price.per_week` | {amount} / week | {amount} / สัปดาห์ |
| `Products.price.per_month` | {amount} / month | {amount} / เดือน |
| `Products.price.free` | Free | ฟรี |
| `Products.price.none` | No price yet | ยังไม่มีราคา |
| `Pricing.save` | Save prices | บันทึกราคา |
| `Pricing.readOnly` | You can see these prices but not change them. | คุณดูราคาเหล่านี้ได้ แต่แก้ไขไม่ได้ |
| `Pricing.method.title` | How it is priced | วิธีคิดราคา |
| `Pricing.method.tiered` | By rental length | ตามระยะเวลาเช่า |
| `Pricing.method.tieredHelp` | A total for each length from 1 to 30 days; longer rentals by the month. | ราคารวมสำหรับแต่ละระยะเวลา 1 ถึง 30 วัน เช่านานกว่านั้นคิดเป็นรายเดือน |
| `Pricing.method.per_period` | Flat fee per period | ราคาต่อช่วงเวลา |
| `Pricing.method.per_periodHelp` | One amount per hour, day, week or month. | ราคาเดียวต่อชั่วโมง วัน สัปดาห์ หรือเดือน |
| `Pricing.method.fixed` | Fixed price | ราคาคงที่ |
| `Pricing.method.fixedHelp` | One amount per order, however long. | ราคาเดียวต่อคำสั่งซื้อ ไม่ว่าจะเช่านานเท่าใด |
| `Pricing.method.free` | Free | ฟรี |
| `Pricing.method.freeHelp` | Shown as included; nothing is charged. | แสดงว่ารวมอยู่แล้ว ไม่คิดเงิน |
| `Pricing.period.hour` | Per hour | ต่อชั่วโมง |
| `Pricing.period.day` | Per day | ต่อวัน |
| `Pricing.period.week` | Per week | ต่อสัปดาห์ |
| `Pricing.period.month` | Per month | ต่อเดือน |
| `Pricing.flat.title` | Flat fee | ราคาต่อช่วงเวลา |
| `Pricing.flat.amount` | Amount ({currency}) | ราคา ({currency}) |
| `Pricing.flat.period` | Period | ช่วงเวลา |
| `Pricing.flat.help` | Every started period is charged. A week is 7 days; a month runs date to date from the pickup. | คิดทุกช่วงเวลาที่เริ่มแล้ว หนึ่งสัปดาห์คือ 7 วัน หนึ่งเดือนนับวันที่ถึงวันที่จากวันรับรถ |
| `Pricing.fixed.title` | Fixed price | ราคาคงที่ |
| `Pricing.fixed.amount` | Price ({currency}) | ราคา ({currency}) |
| `Pricing.fixed.help` | Charged once per order, whatever the length. | คิดครั้งเดียวต่อคำสั่งซื้อ ไม่ว่าจะเช่านานเท่าใด |
| `Pricing.free.title` | Free | ฟรี |
| `Pricing.free.help` | Shown as included on the order. Nothing is charged. | แสดงในคำสั่งซื้อว่ารวมอยู่แล้ว ไม่คิดเงิน |
| `Pricing.tiered.title` | By rental length | ตามระยะเวลาเช่า |
| `Pricing.tiered.own` | Set this product's own prices | กำหนดราคาของสินค้านี้เอง |
| `Pricing.tiered.ownHelp` | Type up to six prices; the days between fill in. | กรอกราคาได้สูงสุดหกช่อง วันที่อยู่ระหว่างกลางจะเติมให้เอง |
| `Pricing.tiered.shared` | Use a shared price list | ใช้ตารางราคาที่ใช้ร่วมกัน |
| `Pricing.tiered.sharedHelp` | One list for several products. Change it once, every product on it follows. | ตารางเดียวสำหรับหลายสินค้า แก้ครั้งเดียว ทุกสินค้าในตารางจะเปลี่ยนตาม |
| `Pricing.tiered.list` | Price list | ตารางราคา |
| `Pricing.tiered.pickList` | Choose a price list | เลือกตารางราคา |
| `Pricing.tiered.noLists` | There are no shared price lists yet. | ยังไม่มีตารางราคาที่ใช้ร่วมกัน |
| `Pricing.tiered.manageLists` | Manage price lists | จัดการตารางราคา |
| `Pricing.tiered.base` | Base price ({currency}) | ราคาฐาน ({currency}) |
| `Pricing.tiered.baseHelp` | This list holds multipliers. Each day's price is this base price × the day's multiplier. | ตารางนี้เก็บตัวคูณ ราคาแต่ละวันคือราคาฐานนี้ × ตัวคูณของวันนั้น |
| `Pricing.tiered.resulting` | Prices for this product | ราคาของสินค้านี้ |
| `Pricing.tiered.longStay` | Long-stay daily rate ({currency}) | ราคาต่อวันสำหรับเช่าระยะยาว ({currency}) |
| `Pricing.tiered.longStayHelp` | For each day after a whole month (rentals of 31 days or more). Blank: the monthly price ÷ 30. | สำหรับแต่ละวันหลังครบเดือน (เช่าตั้งแต่ 31 วันขึ้นไป) เว้นว่าง: ราคารายเดือน ÷ 30 |
| `Pricing.quick.title` | Quick price entry | กรอกราคาแบบด่วน |
| `Pricing.quick.help` | Daily and monthly are required. The days between fill in in equal steps; you can change any day below. | ต้องกรอกรายวันและรายเดือน วันระหว่างกลางจะเพิ่มขึ้นทีละเท่า ๆ กัน คุณแก้ไขวันใดก็ได้ด้านล่าง |
| `Pricing.quick.helpMultipliers` | Daily and monthly are required. Type multipliers, such as 3 or 1.1666. The days between fill in; you can change any day below. | ต้องกรอกรายวันและรายเดือน กรอกตัวคูณ เช่น 3 หรือ 1.1666 วันระหว่างกลางจะเติมให้เอง คุณแก้ไขวันใดก็ได้ด้านล่าง |
| `Pricing.quick.hourly` | Hourly | รายชั่วโมง |
| `Pricing.quick.daily` | Daily (1 day) | รายวัน (1 วัน) |
| `Pricing.quick.weekly` | Weekly (7 days) | รายสัปดาห์ (7 วัน) |
| `Pricing.quick.twoWeeks` | 2 weeks (14 days) | 2 สัปดาห์ (14 วัน) |
| `Pricing.quick.threeWeeks` | 3 weeks (21 days) | 3 สัปดาห์ (21 วัน) |
| `Pricing.quick.monthly` | Monthly (30 days) | รายเดือน (30 วัน) |
| `Pricing.quick.required` | Daily and monthly are both needed. | ต้องกรอกทั้งรายวันและรายเดือน |
| `Pricing.quick.requiredMark` | Required | จำเป็น |
| `Pricing.quick.invalid` | Enter an amount above 0, such as 300 or 300.50. | กรอกราคาที่มากกว่า 0 เช่น 300 หรือ 300.50 |
| `Pricing.quick.invalidMultiplier` | Enter a multiplier above 0, such as 3 or 1.1666. | กรอกตัวคูณที่มากกว่า 0 เช่น 3 หรือ 1.1666 |
| `Pricing.quick.sameEveryDay` | Same price every day | ราคาเท่ากันทุกวัน |
| `Pricing.grid.label` | Price for each length | ราคาสำหรับแต่ละระยะเวลา |
| `Pricing.grid.showAll` | Show all days | แสดงทุกวัน |
| `Pricing.grid.hide` | Hide the days | ซ่อนรายวัน |
| `Pricing.grid.day` | {days, plural, one {# day} other {# days}} | {days, plural, other {#}} วัน |
| `Pricing.grid.fromBox` | from quick entry | จากการกรอกด่วน |
| `Pricing.grid.byHand` | by hand | แก้เอง |
| `Pricing.grid.filled` | filled in | เติมให้อัตโนมัติ |
| `Pricing.grid.reset` | Reset | คืนค่า |
| `Pricing.grid.fallsTitle` | A longer rental can't cost less | เช่านานขึ้นต้องไม่ถูกลง |
| `Pricing.grid.falls` | {day} days cost less than {before} days. Raise it, or lower the days before it. Equal prices are fine. | {day} วันมีราคาต่ำกว่า {before} วัน ให้เพิ่มราคาวันนี้ หรือลดราคาวันก่อนหน้า ราคาเท่ากันได้ |
| `Pricing.grid.invalidDays` | A day typed by hand isn't a valid price. | มีวันที่แก้เองซึ่งไม่ใช่ราคาที่ถูกต้อง |
| `Pricing.deposit.title` | Deposit | เงินมัดจำ |
| `Pricing.deposit.amount` | Deposit ({currency}) | เงินมัดจำ ({currency}) |
| `Pricing.deposit.help` | Taken per vehicle on an order. Blank: the shop's amount; 0: no deposit. | เก็บต่อรถหนึ่งคันในคำสั่งซื้อ เว้นว่าง: ใช้จำนวนของร้าน 0: ไม่เก็บมัดจำ |
| `Pricing.deposit.shopAmount` | Blank uses the shop's amount: {amount}. 0: no deposit for this one. | เว้นว่างจะใช้จำนวนของร้าน: {amount} 0: ไม่เก็บมัดจำสำหรับคันนี้ |
| `Pricing.deposit.firstHelp` | Taken per vehicle on an order. The shop's other deposit choices come with its pricing settings. | เก็บต่อรถหนึ่งคันในคำสั่งซื้อ ตัวเลือกเงินมัดจำอื่นของร้านจะมาพร้อมการตั้งค่าราคา |
| `Pricing.deposit.none` | The shop takes no deposit. | ร้านไม่เก็บเงินมัดจำ |
| `Pricing.deposit.percent` | The shop takes {percent} of each order as a deposit. | ร้านเก็บเงินมัดจำ {percent} ของแต่ละคำสั่งซื้อ |
| `Pricing.deposit.fixed` | The shop takes {amount} per order as a deposit. | ร้านเก็บเงินมัดจำ {amount} ต่อคำสั่งซื้อ |
| `Pricing.tax.title` | Tax | ภาษี |
| `Pricing.tax.label` | Tax on this product | ภาษีของสินค้านี้ |
| `Pricing.tax.default` | Shop default ({name}) | ค่าเริ่มต้นของร้าน ({name}) |
| `Pricing.tax.defaultNone` | Shop default (no tax) | ค่าเริ่มต้นของร้าน (ไม่มีภาษี) |
| `Pricing.tax.none` | Not taxable | ไม่คิดภาษี |
| `Pricing.replacement.title` | Replacement value | มูลค่าทดแทน |
| `Pricing.replacement.amount` | Replacement value ({currency}) | มูลค่าทดแทน ({currency}) |
| `Pricing.replacement.help` | What a lost or broken item costs the customer. | จำนวนเงินที่ลูกค้าต้องจ่ายหากของหายหรือเสียหาย |
| `Pricing.seasons.title` | Seasons | ฤดูกาล |
| `Pricing.seasons.off` | {percent} off | ลด {percent} |
| `Pricing.seasons.more` | {percent} more | เพิ่ม {percent} |
| `Pricing.seasons.yearly` | {from} to {to}, every year | {from} ถึง {to} ทุกปี |
| `Pricing.seasons.once` | {from} to {to} | {from} ถึง {to} |
| `Pricing.seasons.help` | Seasons are set for the whole shop. They change the price for the part of a rental inside them. | ฤดูกาลตั้งไว้สำหรับทั้งร้าน และเปลี่ยนราคาเฉพาะส่วนของการเช่าที่อยู่ในช่วงนั้น |
| `Pricing.check.title` | Check a price | ตรวจสอบราคา |
| `Pricing.check.intro` | Prices a sample rental with these prices. | คิดราคาการเช่าตัวอย่างด้วยราคาเหล่านี้ |
| `Pricing.check.introUnsaved` | Prices a sample rental with the prices on screen, saved or not. | คิดราคาการเช่าตัวอย่างด้วยราคาบนหน้าจอ ไม่ว่าจะบันทึกแล้วหรือยัง |
| `Pricing.check.by` | Sample rental by | การเช่าตัวอย่างตาม |
| `Pricing.check.by_days` | Number of days | จำนวนวัน |
| `Pricing.check.by_dates` | Dates | วันที่ |
| `Pricing.check.pickup` | Pickup | รับรถ |
| `Pricing.check.return` | Return | คืนรถ |
| `Pricing.check.days` | Days | จำนวนวัน |
| `Pricing.check.quantity` | How many | จำนวน |
| `Pricing.check.notPriced` | Fill in the prices to check one. | กรอกราคาก่อนจึงจะตรวจสอบได้ |
| `Pricing.check.cantPrice` | This rental can't be priced. Check the dates and the quantity. | คิดราคาการเช่านี้ไม่ได้ โปรดตรวจสอบวันที่และจำนวน |
| `Pricing.check.listPrice` | List price | ราคาตามตาราง |
| `Pricing.check.season` | Season: {name} | ฤดูกาล: {name} |
| `Pricing.check.seasonDays` | {count, plural, one {# day} other {# days}} inside | {count, plural, other {#}} วันอยู่ในช่วง |
| `Pricing.check.vatIncluded` | Includes VAT {rate} | รวมภาษีมูลค่าเพิ่ม {rate} |
| `Pricing.check.vatAdded` | VAT {rate} | ภาษีมูลค่าเพิ่ม {rate} |
| `Pricing.check.total` | Total | รวม |
| `Pricing.check.deposit` | Deposit | เงินมัดจำ |
| `Pricing.check.depositHelp` | Taken beside the total; never taxed. | เก็บแยกจากยอดรวม ไม่คิดภาษี |
| `Pricing.basis.hours` | {hours, plural, one {# hour} other {# hours}} at {hourly} | {hours, plural, other {#}} ชั่วโมง ชั่วโมงละ {hourly} |
| `Pricing.basis.hoursCapped` | {hours, plural, one {# hour} other {# hours}}, held to the 1-day price | {hours, plural, other {#}} ชั่วโมง ไม่เกินราคา 1 วัน |
| `Pricing.basis.list` | {days, plural, one {# day} other {# days}} from the price list | {days, plural, other {#}} วัน ตามตารางราคา |
| `Pricing.basis.months` | {months, plural, one {# month} other {# months}} and {days, plural, one {# day} other {# days}} at {rate} a day | {months, plural, other {#}} เดือน และ {days, plural, other {#}} วัน วันละ {rate} |
| `Pricing.basis.underOneMonth` | 31 days started: the monthly price | เริ่มวันที่ 31 แล้ว: คิดราคารายเดือน |
| `Pricing.basis.periods_hour` | {count, plural, one {# hour} other {# hours}} | {count, plural, other {#}} ชั่วโมง |
| `Pricing.basis.periods_day` | {count, plural, one {# day} other {# days}} | {count, plural, other {#}} วัน |
| `Pricing.basis.periods_week` | {count, plural, one {# week} other {# weeks}} | {count, plural, other {#}} สัปดาห์ |
| `Pricing.basis.periods_month` | {count, plural, one {# month} other {# months}} | {count, plural, other {#}} เดือน |
| `Pricing.basis.fixed` | Fixed price | ราคาคงที่ |
| `Pricing.basis.free` | Free | ฟรี |
| `Pricing.lists.title` | Price lists | ตารางราคา |
| `Pricing.lists.intro` | Shared price lists. Each product on a list follows it. | ตารางราคาที่ใช้ร่วมกัน ทุกสินค้าในตารางจะใช้ราคาตามตาราง |
| `Pricing.lists.new` | New price list | ตารางราคาใหม่ |
| `Pricing.lists.none` | No shared price lists yet. | ยังไม่มีตารางราคาที่ใช้ร่วมกัน |
| `Pricing.lists.deleted` | Price list deleted. | ลบตารางราคาแล้ว |
| `Pricing.lists.products` | {count, plural, =0 {No products} one {# product} other {# products}} | {count, plural, =0 {ไม่มีสินค้า} other {# สินค้า}} |
| `Pricing.lists.firstDay` | 1 day: {amount} | 1 วัน: {amount} |
| `Pricing.lists.newTitle` | New price list | ตารางราคาใหม่ |
| `Pricing.lists.newIntro` | Choose its kind, name it and enter its prices. | เลือกประเภท ตั้งชื่อ และกรอกราคา |
| `Pricing.lists.editTitle` | Price list | ตารางราคา |
| `Pricing.lists.editIntro` | A shared price list. | ตารางราคาที่ใช้ร่วมกัน |
| `Pricing.lists.added` | Price list saved. | บันทึกตารางราคาแล้ว |
| `Pricing.lists.name` | Name | ชื่อ |
| `Pricing.lists.nameHelp` | For example 300–3000. Names are unique in the shop. | เช่น 300–3000 ชื่อต้องไม่ซ้ำกันในร้าน |
| `Pricing.lists.kind` | What does it hold? | ตารางนี้เก็บอะไร |
| `Pricing.lists.kindAmounts` | Amounts | จำนวนเงิน |
| `Pricing.lists.kindAmountsHelp` | The price for each length, in money. | ราคาสำหรับแต่ละระยะเวลาเป็นจำนวนเงิน |
| `Pricing.lists.kindMultipliers` | Multipliers of a base price | ตัวคูณของราคาฐาน |
| `Pricing.lists.kindMultipliersHelp` | Each product on it sets its own base price, which the list multiplies. | แต่ละสินค้าในตารางกำหนดราคาฐานของตัวเอง แล้วตารางจะคูณให้ |
| `Pricing.lists.kindFixed` | A list's kind can't be changed. | เปลี่ยนประเภทของตารางไม่ได้ |
| `Pricing.lists.sampleBase` | Sample base price ({currency}) | ราคาฐานตัวอย่าง ({currency}) |
| `Pricing.lists.sampleBaseHelp` | Shows what these multipliers come to at this base price. | แสดงราคาที่ได้จากตัวคูณเหล่านี้ที่ราคาฐานนี้ |
| `Pricing.lists.usedBy` | Products on this list | สินค้าในตารางนี้ |
| `Pricing.lists.unused` | No product uses this list yet. | ยังไม่มีสินค้าใช้ตารางนี้ |
| `Pricing.lists.repriceNote` | Saving changes the prices of {count, plural, one {this product} other {these # products}}: | การบันทึกจะเปลี่ยนราคาของสินค้า {count, plural, other {#}} รายการนี้: |
| `Pricing.lists.repriceConfirm` | Saving changes the prices of {count, plural, one {# product} other {# products}}. Save? | การบันทึกจะเปลี่ยนราคาของสินค้า {count, plural, other {#}} รายการ บันทึกหรือไม่ |
| `Pricing.lists.save` | Save price list | บันทึกตารางราคา |
| `Pricing.lists.create` | Create price list | สร้างตารางราคา |
| `Pricing.lists.delete` | Delete price list | ลบตารางราคา |
| `Pricing.lists.deleteConfirm` | Delete this price list? This can't be undone. | ลบตารางราคานี้หรือไม่ ยกเลิกไม่ได้ |
| `Pricing.lists.deleteBlocked` | A list can't be deleted while a product uses it. Move those products to other prices first. | ลบตารางไม่ได้ขณะที่มีสินค้าใช้อยู่ ให้ย้ายสินค้าเหล่านั้นไปใช้ราคาอื่นก่อน |
| `FormErrors.priceListFalls` | A longer rental can't cost less than a shorter one. Equal prices are fine. | เช่านานขึ้นต้องไม่ถูกกว่าเช่าสั้นกว่า ราคาเท่ากันได้ |
| `FormErrors.priceListIncomplete` | A price list needs all 30 days. | ตารางราคาต้องมีครบ 30 วัน |
| `FormErrors.priceListInUse` | This price list is used by a product, so it can't be deleted. Move those products to other prices first. | มีสินค้าใช้ตารางราคานี้อยู่ จึงลบไม่ได้ ให้ย้ายสินค้าเหล่านั้นไปใช้ราคาอื่นก่อน |
| `FormErrors.priceListKindFixed` | A price list's kind can't be changed. | เปลี่ยนประเภทของตารางราคาไม่ได้ |
| `FormErrors.priceListRequired` | Choose a price list, or set this product's own prices. | เลือกตารางราคา หรือกำหนดราคาของสินค้านี้เอง |
| `FormErrors.basePriceRequired` | This list holds multipliers: enter a base price. | ตารางนี้เก็บตัวคูณ: กรอกราคาฐาน |
| `FormErrors.priceRequired` | Enter a price. | กรอกราคา |
| `FormErrors.priceZero` | A price can't be 0. To charge nothing, choose Free. | ราคาเป็น 0 ไม่ได้ ถ้าไม่คิดเงิน ให้เลือกฟรี |
| `FormErrors.methodNotAllowed` | This kind of product can't be priced that way. | สินค้าประเภทนี้คิดราคาแบบนี้ไม่ได้ |
| `FormErrors.depositVehiclesOnly` | Only vehicles have a deposit. | มีเงินมัดจำได้เฉพาะรถเท่านั้น |
| `FormErrors.invalidTaxProfile` | That tax profile is no longer in use. | รายการภาษีนั้นไม่ได้ใช้งานแล้ว |
| `FormErrors.listNameExists` | The shop already has a price list with this name. | ร้านมีตารางราคาชื่อนี้อยู่แล้ว |
| `FormErrors.listNotReady` | Fill in daily and monthly, and fix the days marked in red, before saving. | กรอกรายวันและรายเดือน และแก้วันที่เป็นสีแดงก่อนบันทึก |

## Pricing, stage D6: Settings (15 Nov 2026)

Claude's translations, for Korn or BSR's admin (docs/products-redesign.md §9.12): the Settings sections, Pricing and tax, tax profiles, Seasons, and season lines in a product's History. 130 lines. The terms follow §9.12 and stage D5's list above.

- **A term to settle:** "tax profile" is ประเภทภาษี here; two D5 lines say รายการภาษี (`FormErrors.invalidTaxProfile`, `Products.history.pricing.tax.removed`). One word should be chosen for both.
- **Tax words are not ours to choose:** ราคาของเรารวมภาษีแล้ว ("Our prices include tax"), บวกภาษีเพิ่ม ("Tax is added on top") and ไม่คิดภาษี ("No tax") are to be confirmed by Korn or the shop's accountant as the Revenue Department's wording. The one-tap profile for Thailand is stored with the name "VAT 7%" in every language: it is the shop's data, which the owner can rename.
- **Seasons:** โลว์ซีซั่น is used as the example name, as shops say it. "20% off" and "20% more" are whole messages (ลด {percent}, เพิ่ม {percent}), never a sign joined to a number.
- Thai has no plural: a count is one message with the number (`{count, plural, other {สินค้า # รายการ}}`).
- Names, amounts and dates are never in a translation: `{names}`, `{amount}`, `{from}`, `{to}` are filled in the viewer's format. The browser test checks Pricing and tax and New season in Thai at 375 px.

| Key | English | Thai |
| --- | --- | --- |
| `Settings.nav.label` | Settings sections | หมวดการตั้งค่า |
| `Settings.nav.shop` | Shop | ร้าน |
| `Settings.nav.pricing` | Pricing and tax | ราคาและภาษี |
| `Settings.nav.seasons` | Seasons | ฤดูกาล |
| `Settings.nav.priceLists` | Price lists | ตารางราคา |
| `Settings.pricing.title` | Pricing and tax | ราคาและภาษี |
| `Settings.pricing.intro` | How the shop's prices are filled in, taxed and secured. Each product's own prices are on its Pricing tab. | วิธีกรอกราคา คิดภาษี และเก็บเงินมัดจำของร้าน ราคาของสินค้าแต่ละรายการอยู่ในแท็บราคาของสินค้านั้น |
| `Settings.pricing.save` | Save pricing settings | บันทึกการตั้งค่าราคา |
| `Settings.pricing.firstSaveNote` | Saving here for the first time fixes the shop's currency as {currency}. It can't be changed after that. | การบันทึกครั้งแรกที่นี่จะกำหนดสกุลเงินของร้านเป็น {currency} และเปลี่ยนภายหลังไม่ได้ |
| `Settings.pricing.firstSaveConfirm` | Saving fixes the shop's currency as {currency}, and it can't be changed after that. Save? | การบันทึกจะกำหนดสกุลเงินของร้านเป็น {currency} และเปลี่ยนภายหลังไม่ได้ บันทึกหรือไม่ |
| `Settings.pricing.rounding.title` | Rounding | การปัดเศษ |
| `Settings.pricing.rounding.intro` | Quick entry rounds the days it fills in to this step. Prices already saved never change. | การกรอกราคาด่วนจะปัดวันที่เติมให้อัตโนมัติตามขั้นนี้ ราคาที่บันทึกไว้แล้วจะไม่เปลี่ยน |
| `Settings.pricing.rounding.label` | Rounding step ({currency}) | ขั้นการปัดเศษ ({currency}) |
| `Settings.pricing.rounding.help` | Blank uses {step}. Changing it only affects days filled in from now on. | เว้นว่างจะใช้ {step} การเปลี่ยนมีผลเฉพาะวันที่เติมให้ตั้งแต่นี้ไป |
| `Settings.pricing.tax.title` | Tax | ภาษี |
| `Settings.pricing.tax.intro` | Whether the prices you type include tax, and the tax most products charge. | ราคาที่คุณกรอกรวมภาษีหรือไม่ และภาษีที่สินค้าส่วนใหญ่ใช้ |
| `Settings.pricing.tax.style` | Prices and tax | ราคาและภาษี |
| `Settings.pricing.tax.inclusive` | Our prices include tax | ราคาของเรารวมภาษีแล้ว |
| `Settings.pricing.tax.inclusiveHelp` | The price a customer sees is what they pay; the tax is worked out inside it. | ราคาที่ลูกค้าเห็นคือราคาที่จ่าย ภาษีคิดอยู่ในราคานั้น |
| `Settings.pricing.tax.exclusive` | Tax is added on top | บวกภาษีเพิ่ม |
| `Settings.pricing.tax.exclusiveHelp` | The prices you type are before tax; the tax is added to the total. | ราคาที่คุณกรอกเป็นราคาก่อนภาษี ภาษีจะบวกเข้าในยอดรวม |
| `Settings.pricing.tax.noProfiles` | Add a tax profile below to charge tax. Until then the shop charges no tax. | เพิ่มประเภทภาษีด้านล่างเพื่อคิดภาษี จนกว่าจะเพิ่ม ร้านจะไม่คิดภาษี |
| `Settings.pricing.tax.default` | Default tax profile | ประเภทภาษีเริ่มต้น |
| `Settings.pricing.tax.defaultHelp` | Used by every product set to "Shop default". | ใช้กับทุกสินค้าที่ตั้งเป็น "ค่าเริ่มต้นของร้าน" |
| `Settings.pricing.tax.defaultNone` | No tax | ไม่คิดภาษี |
| `Settings.pricing.deposit.title` | Deposit | เงินมัดจำ |
| `Settings.pricing.deposit.intro` | What an order asks as a deposit. Never taxed or discounted. | เงินมัดจำที่เก็บต่อคำสั่งซื้อ ไม่คิดภาษีและไม่มีส่วนลด |
| `Settings.pricing.deposit.none` | No deposit | ไม่เก็บเงินมัดจำ |
| `Settings.pricing.deposit.noneHelp` | Orders take no deposit. Deposits saved on vehicles are kept for later. | คำสั่งซื้อไม่เก็บเงินมัดจำ เงินมัดจำที่บันทึกไว้ในรถแต่ละคันจะเก็บไว้ใช้ภายหลัง |
| `Settings.pricing.deposit.percent_of_order` | A percentage of the order | เป็นเปอร์เซ็นต์ของคำสั่งซื้อ |
| `Settings.pricing.deposit.percent_of_orderHelp` | Of the order's total after discounts, tax included. | ของยอดรวมหลังหักส่วนลด รวมภาษีแล้ว |
| `Settings.pricing.deposit.fixed_per_order` | A fixed amount per order | จำนวนคงที่ต่อคำสั่งซื้อ |
| `Settings.pricing.deposit.fixed_per_orderHelp` | The same amount however many vehicles. | จำนวนเท่ากันไม่ว่าจะเช่ากี่คัน |
| `Settings.pricing.deposit.per_product` | Per vehicle | ต่อคัน |
| `Settings.pricing.deposit.per_productHelp` | Each vehicle's own deposit, set on its Pricing tab, times how many. | เงินมัดจำของรถแต่ละคันที่ตั้งในแท็บราคา คูณจำนวนคัน |
| `Settings.pricing.deposit.percent` | Percentage of the order | เปอร์เซ็นต์ของคำสั่งซื้อ |
| `Settings.pricing.deposit.percentHelp` | For example 20 or 12.5. | เช่น 20 หรือ 12.5 |
| `Settings.pricing.deposit.fixedAmount` | Amount per order ({currency}) | จำนวนต่อคำสั่งซื้อ ({currency}) |
| `Settings.pricing.deposit.fixedAmountHelp` | Taken once per order. | เก็บครั้งเดียวต่อคำสั่งซื้อ |
| `Settings.pricing.deposit.shopAmount` | Shop amount per vehicle ({currency}) | จำนวนของร้านต่อคัน ({currency}) |
| `Settings.pricing.deposit.shopAmountHelp` | For a vehicle with no deposit of its own. Blank: none. | สำหรับรถที่ไม่มีเงินมัดจำของตัวเอง เว้นว่าง: ไม่เก็บ |
| `Settings.pricing.coupons.title` | Coupons | คูปอง |
| `Settings.pricing.coupons.label` | Accept coupons | รับคูปอง |
| `Settings.pricing.coupons.later` | You will be able to create coupons in a later update. | คุณจะสร้างคูปองได้ในการอัปเดตครั้งต่อไป |
| `Settings.pricing.profiles.title` | Tax profiles | ประเภทภาษี |
| `Settings.pricing.profiles.intro` | A name and a rate for each tax the shop charges. Choose the default above. | ชื่อและอัตราของภาษีแต่ละประเภทที่ร้านเก็บ เลือกค่าเริ่มต้นด้านบน |
| `Settings.pricing.profiles.none` | No tax profiles yet. | ยังไม่มีประเภทภาษี |
| `Settings.pricing.profiles.isDefault` | Default | ค่าเริ่มต้น |
| `Settings.pricing.profiles.unused` | No product names this profile. | ไม่มีสินค้าที่ใช้ประเภทภาษีนี้ |
| `Settings.pricing.profiles.usedBy` | Named by {count, plural, one {# product} other {# products}}: {names} | ใช้กับ{count, plural, other {สินค้า # รายการ}}: {names} |
| `Settings.pricing.profiles.edit` | Change name or rate | เปลี่ยนชื่อหรืออัตรา |
| `Settings.pricing.profiles.save` | Save profile | บันทึกประเภทภาษี |
| `Settings.pricing.profiles.rateConfirm` | This changes the tax on {count, plural, one {# product} other {# products}}: {names}. Save? | การนี้จะเปลี่ยนภาษีของ{count, plural, other {สินค้า # รายการ}}: {names} บันทึกหรือไม่ |
| `Settings.pricing.profiles.remove` | Remove | นำออก |
| `Settings.pricing.profiles.removeConfirm` | Remove {name}? Products can't choose it any more. Old orders keep it. | นำ {name} ออกหรือไม่ สินค้าจะเลือกประเภทนี้ไม่ได้อีก คำสั่งซื้อเดิมยังคงใช้อยู่ |
| `Settings.pricing.profiles.addUsual` | Add {name} as the default | เพิ่ม {name} เป็นค่าเริ่มต้น |
| `Settings.pricing.profiles.add` | Add a tax profile | เพิ่มประเภทภาษี |
| `Settings.pricing.profiles.addSave` | Add profile | เพิ่มประเภทภาษี |
| `Settings.pricing.profiles.archived` | Removed profiles | ประเภทภาษีที่นำออกแล้ว |
| `Settings.pricing.profiles.restore` | Bring back | นำกลับมาใช้ |
| `Settings.pricing.profiles.name` | Name | ชื่อ |
| `Settings.pricing.profiles.rate` | Rate (%) | อัตรา (%) |
| `Settings.pricing.profiles.rateHelp` | For example 7. From 0 to 100. | เช่น 7 ตั้งแต่ 0 ถึง 100 |
| `Settings.seasons.title` | Seasons | ฤดูกาล |
| `Settings.seasons.intro` | Prices up or down by a percentage over a range of dates, on the part of a rental inside it. | ปรับราคาขึ้นหรือลงเป็นเปอร์เซ็นต์ในช่วงวันที่กำหนด เฉพาะส่วนของการเช่าที่อยู่ในช่วงนั้น |
| `Settings.seasons.new` | New season | ฤดูกาลใหม่ |
| `Settings.seasons.deleted` | Season deleted. | ลบฤดูกาลแล้ว |
| `Settings.seasons.none` | No seasons yet. | ยังไม่มีฤดูกาล |
| `Settings.seasons.off` | Off | ปิด |
| `Settings.seasons.yearly` | {from} to {to}, every year | {from} ถึง {to} ทุกปี |
| `Settings.seasons.once` | {from} to {to} | {from} ถึง {to} |
| `Settings.seasons.allProducts` | All products | สินค้าทั้งหมด |
| `Settings.seasons.someProducts` | {count, plural, =0 {No products} one {# product} other {# products}} | {count, plural, =0 {ไม่มีสินค้า} other {สินค้า # รายการ}} |
| `Settings.seasons.decreaseBy` | {percent} off | ลด {percent} |
| `Settings.seasons.increaseBy` | {percent} more | เพิ่ม {percent} |
| `Settings.seasons.newTitle` | New season | ฤดูกาลใหม่ |
| `Settings.seasons.newIntro` | Name it, choose its dates and how much prices change. | ตั้งชื่อ เลือกวันที่ และกำหนดว่าราคาจะเปลี่ยนเท่าใด |
| `Settings.seasons.editTitle` | Season | ฤดูกาล |
| `Settings.seasons.editIntro` | A season changes prices by rental length and flat fees only: never a fixed price, a free item or a deposit. | ฤดูกาลเปลี่ยนเฉพาะราคาตามระยะเวลาเช่าและราคาต่อช่วงเวลา ไม่เปลี่ยนราคาคงที่ สินค้าฟรี หรือเงินมัดจำ |
| `Settings.seasons.added` | Season saved. | บันทึกฤดูกาลแล้ว |
| `Settings.seasons.save` | Save season | บันทึกฤดูกาล |
| `Settings.seasons.create` | Create season | สร้างฤดูกาล |
| `Settings.seasons.name` | Name | ชื่อ |
| `Settings.seasons.nameHelp` | For example Low season. | เช่น โลว์ซีซั่น |
| `Settings.seasons.startsOn` | First day | วันแรก |
| `Settings.seasons.endsOn` | Last day | วันสุดท้าย |
| `Settings.seasons.repeatsYearly` | Every year | ทุกปี |
| `Settings.seasons.repeatsYearlyHelp` | The same days each year; the year is ignored, and a season may run over the new year. | วันเดียวกันทุกปี ไม่นับปี และฤดูกาลข้ามปีใหม่ได้ |
| `Settings.seasons.change` | Price change | การเปลี่ยนราคา |
| `Settings.seasons.changeIntro` | Worked out on the list price for the days of a rental inside the season. | คิดจากราคาตามตาราง สำหรับวันของการเช่าที่อยู่ในฤดูกาล |
| `Settings.seasons.direction` | Direction | ทิศทาง |
| `Settings.seasons.decrease` | Decrease | ลด |
| `Settings.seasons.increase` | Increase | เพิ่ม |
| `Settings.seasons.percent` | Percentage | เปอร์เซ็นต์ |
| `Settings.seasons.percentHelp` | For example 20 or 12.5. A decrease is below 100%. | เช่น 20 หรือ 12.5 การลดต้องน้อยกว่า 100% |
| `Settings.seasons.products` | Products | สินค้า |
| `Settings.seasons.productsIntro` | Which products it changes. | สินค้าที่ฤดูกาลนี้เปลี่ยนราคา |
| `Settings.seasons.scopeAll` | All products | สินค้าทั้งหมด |
| `Settings.seasons.scopeChosen` | Chosen products | สินค้าที่เลือก |
| `Settings.seasons.search` | Search products | ค้นหาสินค้า |
| `Settings.seasons.retired` | (retired) | (เลิกใช้แล้ว) |
| `Settings.seasons.active` | Season on | เปิดฤดูกาล |
| `Settings.seasons.activeHelp` | Switched off, it stays saved and changes no price. | เมื่อปิด ฤดูกาลยังบันทึกไว้และไม่เปลี่ยนราคา |
| `Settings.seasons.delete` | Delete season | ลบฤดูกาล |
| `Settings.seasons.deleteConfirm` | Delete this season? This can't be undone. | ลบฤดูกาลนี้หรือไม่ ย้อนกลับไม่ได้ |
| `Products.history.pricing.line.seasonAdded` | {who} added the season {name}: {change}, {when} | {who} เพิ่มฤดูกาล {name}: {change} {when} |
| `Products.history.pricing.line.seasonRemoved` | {who} removed the season {name} | {who} นำฤดูกาล {name} ออก |
| `Products.history.pricing.line.seasonChanged` | {who} changed the season {name} from {from} to {to} | {who} เปลี่ยนฤดูกาล {name} จาก {from} เป็น {to} |
| `Products.history.pricing.line.seasonDatesChanged` | {who} changed the dates of the season {name} from {from} to {to} | {who} เปลี่ยนวันที่ของฤดูกาล {name} จาก {from} เป็น {to} |
| `Products.history.pricing.line.seasonRenamed` | {who} renamed the season {from} to {to} | {who} เปลี่ยนชื่อฤดูกาล {from} เป็น {to} |
| `Products.history.pricing.line.seasonOff` | {who} switched off the season {name} | {who} ปิดฤดูกาล {name} |
| `Products.history.pricing.line.seasonOn` | {who} switched on the season {name} | {who} เปิดฤดูกาล {name} |
| `Products.history.pricing.seasonOff` | {percent} off | ลด {percent} |
| `Products.history.pricing.seasonMore` | {percent} more | เพิ่ม {percent} |
| `Products.history.pricing.seasonYearly` | {from} to {to}, every year | {from} ถึง {to} ทุกปี |
| `Products.history.pricing.seasonOnce` | {from} to {to} | {from} ถึง {to} |
| `Pricing.deposit.change` | Change in Settings | เปลี่ยนในการตั้งค่า |
| `FormErrors.invalidPercent` | Enter a percentage such as 20 or 12.5. | กรอกเปอร์เซ็นต์ เช่น 20 หรือ 12.5 |
| `FormErrors.percentZero` | Enter a percentage above 0. | กรอกเปอร์เซ็นต์ที่มากกว่า 0 |
| `FormErrors.decreaseTooLarge` | A decrease must be below 100%. | การลดต้องน้อยกว่า 100% |
| `FormErrors.increaseTooLarge` | At most 1,000%. | สูงสุด 1,000% |
| `FormErrors.seasonEndsBeforeStart` | The last day is before the first. Tick "Every year" for a season over the new year. | วันสุดท้ายอยู่ก่อนวันแรก เลือก "ทุกปี" สำหรับฤดูกาลที่ข้ามปีใหม่ |
| `FormErrors.seasonNoProducts` | Choose at least one product, or All products. | เลือกสินค้าอย่างน้อยหนึ่งรายการ หรือสินค้าทั้งหมด |
| `FormErrors.invalidRate` | Enter a rate from 0 to 100. | กรอกอัตราตั้งแต่ 0 ถึง 100 |
| `FormErrors.taxProfileInUse` | Still named by {count, plural, one {# product} other {# products}}: {names}. Move them to another tax choice on their Pricing tab first. | ยังมี{count, plural, other {สินค้า # รายการ}}ที่ใช้อยู่: {names} ย้ายไปใช้ภาษีแบบอื่นในแท็บราคาของสินค้านั้นก่อน |
| `FormErrors.taxProfileIsDefault` | This is the shop's default tax profile. Choose another default first. | นี่คือประเภทภาษีเริ่มต้นของร้าน เลือกค่าเริ่มต้นอื่นก่อน |
| `FormErrors.profileNameExists` | A tax profile with this name already exists. | มีประเภทภาษีชื่อนี้แล้ว |
| `FormErrors.depositNumberRequired` | Enter the deposit's percentage or amount. | กรอกเปอร์เซ็นต์หรือจำนวนเงินมัดจำ |
| `FormErrors.invalidSeason` | Check the season's details and try again. | ตรวจสอบรายละเอียดของฤดูกาลแล้วลองอีกครั้ง |
| `FormErrors.profileAddedNotDefault` | The profile was added but couldn't be made the default. Choose it above and save. | เพิ่มประเภทภาษีแล้ว แต่ตั้งเป็นค่าเริ่มต้นไม่ได้ เลือกด้านบนแล้วบันทึก |
| `FormErrors.unit_busy` | Someone is saving a booking or a block on this one right now. Please try again. | มีคนกำลังบันทึกการจองหรือบล็อกของรายการนี้อยู่ โปรดลองอีกครั้ง |
| `Fleet.unit.moveBookingsConfirm` | This vehicle has an upcoming booking. It will move with it to {destination}. / This vehicle has # upcoming bookings. They will move with it to {destination}. | {count, plural, other {รถคันนี้มีการจองที่กำลังจะมาถึง # รายการ การจองจะย้ายตามรถไปที่ {destination}}} |
| `FormErrors.unit_has_bookings` | This vehicle has upcoming bookings. Change its product or location on its Details form, which moves the bookings with it. | รถคันนี้มีการจองที่กำลังจะมาถึง เปลี่ยนสินค้าหรือสาขาในฟอร์มรายละเอียดของรถ ซึ่งจะย้ายการจองตามไปด้วย |
| `FormErrors.bookingsChanged` | This vehicle's bookings changed while this form was open. Reload the page to see them, then make your change again. | การจองของรถคันนี้เปลี่ยนไปขณะที่ฟอร์มนี้เปิดอยู่ โหลดหน้านี้ใหม่เพื่อดูข้อมูลล่าสุด แล้วแก้ไขอีกครั้ง |

## Phase 2, stage 6: extras on screens (17 Nov 2026)

Claude’s translations, for Korn or BSR’s admin: the Extras tab of a vehicle, Settings › Extras, the History lines and the save messages. 63 lines.

- **Extras is ของเสริม** (the tab, the Settings section and the messages). The words already used for the products themselves stay: rental gear อุปกรณ์ให้เช่า, service บริการ.
- **“Most per vehicle” is สูงสุดต่อคัน** (the owner’s label, 17 Nov 2026: up to N with each vehicle, not per booking). “Included free” is รวมให้ฟรี.
- **“Not offered for this vehicle” is ไม่เสนอสำหรับรถรุ่นนี้**: รุ่น because the switch is on the vehicle product, which covers every bike of that model.
- Thai has no plural: `{count}` is a number in a sentence. Names and numbers are never in a translation.

| Key | English | Thai |
| --- | --- | --- |
| `Settings.nav.extras` | Extras | ของเสริม |
| `Settings.extras.title` | Extras | ของเสริม |
| `Settings.extras.intro` | The rental gear and services offered with every vehicle of the shop. | อุปกรณ์ให้เช่าและบริการที่ร้านเสนอพร้อมรถทุกคัน |
| `FormErrors.extrasTryAgain` | Someone is saving a booking for this vehicle right now, so nothing was saved. Please try again. | มีคนกำลังบันทึกการจองของรถรุ่นนี้อยู่ จึงยังไม่ได้บันทึก โปรดลองอีกครั้ง |
| `FormErrors.extrasOnlyOwnerOrManager` | Only an owner or a manager can change extras. | เฉพาะเจ้าของหรือผู้จัดการเท่านั้นที่เปลี่ยนของเสริมได้ |
| `FormErrors.extrasInvalid` | Check the extras and try again. | ตรวจสอบของเสริมแล้วลองอีกครั้ง |
| `FormErrors.extrasProductNotFound` | This vehicle no longer exists. Reload the page. | ไม่มีรถรุ่นนี้แล้ว โหลดหน้านี้ใหม่ |
| `FormErrors.extrasExtraNotFound` | One of these extras no longer exists, or isn't rental gear or a service. Reload the page. | ของเสริมบางรายการไม่มีอยู่แล้ว หรือไม่ใช่อุปกรณ์ให้เช่าหรือบริการ โหลดหน้านี้ใหม่ |
| `FormErrors.extrasMostBelowIncluded` | The most per vehicle can't be below the number included. | จำนวนสูงสุดต่อคันต้องไม่น้อยกว่าจำนวนที่รวมให้ |
| `FormErrors.extrasCheckLines` | Check the lines marked below. | ตรวจสอบรายการที่มีเครื่องหมายด้านล่าง |
| `Products.tabs.extras` | Extras | ของเสริม |
| `Products.history.extras.everyTitle` | History | ประวัติ |
| `Products.history.extras.one` | {who} {what} | {who} {what} |
| `Products.history.extras.oneEvery` | {who} {what} (every vehicle) | {who} {what} (รถทุกคัน) |
| `Products.history.extras.many` | {who} changed the extras | {who} เปลี่ยนของเสริม |
| `Products.history.extras.manyEvery` | {who} changed the extras offered with every vehicle | {who} เปลี่ยนของเสริมที่เสนอพร้อมรถทุกคัน |
| `Products.history.extras.added` | added {name}: {included} included, no limit per vehicle | เพิ่ม {name}: รวมให้ {included} ไม่จำกัดต่อคัน |
| `Products.history.extras.addedMost` | added {name}: {included} included, most {most} per vehicle | เพิ่ม {name}: รวมให้ {included} สูงสุด {most} ต่อคัน |
| `Products.history.extras.removed` | removed {name} | นำ {name} ออก |
| `Products.history.extras.notOffered` | set {name} to Not offered for this vehicle | ตั้ง {name} เป็นไม่เสนอสำหรับรถรุ่นนี้ |
| `Products.history.extras.offeredAgain` | offered {name} again, as the list for every vehicle says | เสนอ {name} อีกครั้งตามรายการสำหรับรถทุกคัน |
| `Products.history.extras.reordered` | changed the order of the extras | เปลี่ยนลำดับของเสริม |
| `Products.history.extras.includedChanged` | changed {name}'s included from {from} to {to} | เปลี่ยนจำนวนที่รวมให้ของ {name} จาก {from} เป็น {to} |
| `Products.history.extras.mostChanged` | changed {name}'s most per vehicle from {from} to {to} | เปลี่ยนจำนวนสูงสุดต่อคันของ {name} จาก {from} เป็น {to} |
| `Products.history.extras.noLimit` | no limit | ไม่จำกัด |
| `Products.history.extras.deletedName` | {name} (deleted) | {name} (ลบแล้ว) |
| `Products.history.extras.removedProduct` | a deleted product | สินค้าที่ถูกลบ |
| `Products.extras.intro` | The rental gear and services offered with this vehicle. Online bookings take up to the most per vehicle; staff can add more at the counter. | อุปกรณ์ให้เช่าและบริการที่เสนอพร้อมรถรุ่นนี้ การจองออนไลน์รับได้ไม่เกินจำนวนสูงสุดต่อคัน พนักงานที่หน้าร้านเพิ่มได้มากกว่านั้น |
| `Products.extras.introRead` | The rental gear and services offered with this vehicle. | อุปกรณ์ให้เช่าและบริการที่เสนอพร้อมรถรุ่นนี้ |
| `Products.extras.everyIntro` | Offered with every vehicle. A vehicle can set its own, or switch one off with "Not offered for this vehicle", on its Extras tab. | เสนอพร้อมรถทุกคัน รถแต่ละรุ่นตั้งค่าของตัวเองได้ หรือปิดรายการด้วย "ไม่เสนอสำหรับรถรุ่นนี้" ในแท็บของเสริมของรถรุ่นนั้น |
| `Products.extras.ownTitle` | Offered with this vehicle | เสนอพร้อมรถรุ่นนี้ |
| `Products.extras.everyTitle` | Offered with every vehicle | เสนอพร้อมรถทุกคัน |
| `Products.extras.ownNone` | Nothing of its own yet. | ยังไม่มีรายการของรถรุ่นนี้เอง |
| `Products.extras.everyNone` | Nothing is offered with every vehicle yet. | ยังไม่มีรายการที่เสนอพร้อมรถทุกคัน |
| `Products.extras.shopTitle` | From the list for every vehicle | จากรายการสำหรับรถทุกคัน |
| `Products.extras.shopIntro` | Offered with this vehicle too, unless you switch it off here. | เสนอพร้อมรถรุ่นนี้ด้วย เว้นแต่จะปิดไว้ที่นี่ |
| `Products.extras.shopNone` | The shop offers nothing with every vehicle. | ร้านยังไม่มีรายการที่เสนอพร้อมรถทุกคัน |
| `Products.extras.shopLink` | Settings › Extras: what every vehicle offers | การตั้งค่า › ของเสริม: รายการสำหรับรถทุกคัน |
| `Products.extras.setAbove` | Set for this vehicle above. | ตั้งค่าสำหรับรถรุ่นนี้ไว้ด้านบนแล้ว |
| `Products.extras.notOffered` | Not offered for this vehicle | ไม่เสนอสำหรับรถรุ่นนี้ |
| `Products.extras.notOfferedHere` | Not offered for this vehicle. | ไม่เสนอสำหรับรถรุ่นนี้ |
| `Products.extras.included` | Included free | รวมให้ฟรี |
| `Products.extras.includedHelp` | Free with each vehicle. | ฟรีกับรถแต่ละคัน |
| `Products.extras.most` | Most per vehicle | สูงสุดต่อคัน |
| `Products.extras.mostHelp` | Online bookings take up to this many with each vehicle. Empty: no limit. | การจองออนไลน์รับได้ไม่เกินจำนวนนี้ต่อรถหนึ่งคัน เว้นว่าง: ไม่จำกัด |
| `Products.extras.noLimit` | No limit | ไม่จำกัด |
| `Products.extras.includedCount` | {count} included | รวมให้ {count} |
| `Products.extras.mostCount` | Most per vehicle: {count} | สูงสุดต่อคัน: {count} |
| `Products.extras.mostNone` | Most per vehicle: no limit | สูงสุดต่อคัน: ไม่จำกัด |
| `Products.extras.addLabel` | Add rental gear or a service | เพิ่มอุปกรณ์ให้เช่าหรือบริการ |
| `Products.extras.choose` | Choose… | เลือก… |
| `Products.extras.add` | Add | เพิ่ม |
| `Products.extras.save` | Save extras | บันทึกของเสริม |
| `Products.extras.moveUp` | Move {name} up | เลื่อน {name} ขึ้น |
| `Products.extras.moveDown` | Move {name} down | เลื่อน {name} ลง |
| `Products.extras.remove` | Remove {name} | นำ {name} ออก |
| `Products.extras.unknown` | A product that no longer exists | สินค้าที่ไม่มีอยู่แล้ว |
| `Products.extras.retired` | Retired: not offered | ปลดระวาง: ไม่เสนอ |
| `Products.extras.noPrice` | No price yet: not offered | ยังไม่มีราคา: ไม่เสนอ |
| `Products.extras.noProducts` | The shop has no rental gear or services yet. Add them on the Products page. | ร้านยังไม่มีอุปกรณ์ให้เช่าหรือบริการ เพิ่มได้ที่หน้าสินค้า |
| `Products.extras.readOnly` | Only an owner or a manager can change extras. | เฉพาะเจ้าของหรือผู้จัดการเท่านั้นที่เปลี่ยนของเสริมได้ |
| `Products.extras.type.gear` | Rental gear | อุปกรณ์ให้เช่า |
| `Products.extras.type.service` | Service | บริการ |

## Phase 2, stage 9: coupon screens (18 Nov 2026)

New Thai lines on the branch `platform/phase-2-stage-9-coupon-screens`: Settings › Coupons (list, form, History), the returning-customer card on Settings › Pricing and tax, Check a price with extras, a coupon code and the "Returning customer" tick, and the words for every coupon refusal. Claude's translations; please check. Words chosen: คูปอง (coupon), ส่วนลดลูกค้าเก่า (returning-customer discount), เก็บถาวร (archive), นำกลับมา (bring back), ใช้ร่วมกับ (combined with). Gone: `Settings.pricing.coupons.later`.

| Key | English | Thai |
| --- | --- | --- |
| `Settings.nav.coupons` | Coupons | คูปอง |
| `Settings.coupons.title` | Coupons | คูปอง |
| `Settings.coupons.intro` | Codes a customer gives for a discount. Each one says how much it takes off, on what, and when. | รหัสที่ลูกค้าใช้รับส่วนลด แต่ละรหัสกำหนดว่าลดเท่าไร ใช้กับอะไร และใช้ได้เมื่อไร |
| `Settings.coupons.new` | New coupon | คูปองใหม่ |
| `Settings.coupons.none` | No coupons yet. Start with “New coupon”. | ยังไม่มีคูปอง เริ่มที่ “คูปองใหม่” |
| `Settings.coupons.listLabel` | Coupons | คูปอง |
| `Settings.coupons.notAccepting` | The shop doesn’t accept coupons right now, so no code takes anything off. You can still create and edit coupons. Switch on “Accept coupons” in <link>Settings › Pricing and tax</link>. | ขณะนี้ร้านไม่รับคูปอง จึงไม่มีรหัสใดลดราคาได้ แต่ยังสร้างและแก้ไขคูปองได้ เปิด “รับคูปอง” ได้ที่ <link>การตั้งค่า › ราคาและภาษี</link> |
| `Settings.coupons.status_on` | On | เปิด |
| `Settings.coupons.status_off` | Off | ปิด |
| `Settings.coupons.status_archived` | Archived | เก็บถาวร |
| `Settings.coupons.percentOff` | {percent} off | ลด {percent} |
| `Settings.coupons.amountOff` | {amount} off | ลด {amount} |
| `Settings.coupons.usesOf` | Used {used} of {limit} | ใช้แล้ว {used} จาก {limit} |
| `Settings.coupons.usesNoLimit` | Used {used} | ใช้แล้ว {used} |
| `Settings.coupons.usesUnknown` | Uses: not shown (its code is used by a newer coupon) | จำนวนที่ใช้: ไม่แสดง (คูปองใหม่ใช้รหัสนี้แล้ว) |
| `Settings.coupons.edit` | Edit | แก้ไข |
| `Settings.coupons.view` | View | ดู |
| `Settings.coupons.switchOn` | Switch on | เปิด |
| `Settings.coupons.switchOff` | Switch off | ปิด |
| `Settings.coupons.archive` | Archive | เก็บถาวร |
| `Settings.coupons.restore` | Bring back | นำกลับมา |
| `Settings.coupons.archiveConfirm` | Archive {code}? It can no longer be used, and its code becomes free for a new coupon. Bookings that used it keep their discount. | เก็บ {code} ถาวรหรือไม่ จะใช้คูปองนี้ไม่ได้อีก และรหัสนี้จะนำไปใช้กับคูปองใหม่ได้ การจองที่ใช้ไปแล้วยังได้ส่วนลดเหมือนเดิม |
| `Settings.coupons.newTitle` | New coupon | คูปองใหม่ |
| `Settings.coupons.newIntro` | Only the code and the discount are needed. Leave a box empty for no limit. | ต้องกรอกเพียงรหัสและส่วนลด เว้นช่องว่างไว้หากไม่จำกัด |
| `Settings.coupons.editTitle` | Coupon | คูปอง |
| `Settings.coupons.editIntro` | This coupon is on: customers can use its code. | คูปองนี้เปิดอยู่: ลูกค้าใช้รหัสนี้ได้ |
| `Settings.coupons.offIntro` | This coupon is off: its code takes nothing off until it is switched on. | คูปองนี้ปิดอยู่: รหัสนี้จะไม่ลดราคาจนกว่าจะเปิด |
| `Settings.coupons.archivedIntro` | This coupon is archived and can’t be changed. “Bring back” makes it usable again, unless another coupon has its code now. | คูปองนี้ถูกเก็บถาวรและแก้ไขไม่ได้ “นำกลับมา” จะทำให้ใช้ได้อีกครั้ง เว้นแต่มีคูปองอื่นใช้รหัสนี้อยู่ |
| `Settings.coupons.added` | Coupon created. | สร้างคูปองแล้ว |
| `Settings.coupons.save` | Save coupon | บันทึกคูปอง |
| `Settings.coupons.create` | Create coupon | สร้างคูปอง |
| `Settings.coupons.code` | Code | รหัส |
| `Settings.coupons.codeHelp` | What the customer types. Letters A to Z and numbers 0 to 9, up to 40. Spaces are taken out and small letters made capitals. | สิ่งที่ลูกค้าพิมพ์ ใช้ตัวอักษร A ถึง Z และตัวเลข 0 ถึง 9 ไม่เกิน 40 ตัว ระบบจะตัดช่องว่างออกและเปลี่ยนตัวพิมพ์เล็กเป็นตัวพิมพ์ใหญ่ |
| `Settings.coupons.codeStoredAs` | Saved as {code} | จะบันทึกเป็น {code} |
| `Settings.coupons.codeCantSave` | This code can’t be saved: use only the letters A to Z and the numbers 0 to 9. Thai letters and full-width characters (such as Ａ or ０) can’t be used. | บันทึกรหัสนี้ไม่ได้: ใช้ได้เฉพาะตัวอักษร A ถึง Z และตัวเลข 0 ถึง 9 ใช้อักษรไทยและอักขระแบบเต็มความกว้าง (เช่น Ａ หรือ ０) ไม่ได้ |
| `Settings.coupons.name` | Name (for the shop) | ชื่อ (สำหรับร้าน) |
| `Settings.coupons.nameHelp` | Your own note, such as “Songkran flyer”. Customers don’t see it. | บันทึกของร้านเอง เช่น “ใบปลิวสงกรานต์” ลูกค้าไม่เห็น |
| `Settings.coupons.value` | Discount | ส่วนลด |
| `Settings.coupons.kind` | Kind | ประเภท |
| `Settings.coupons.kindPercent` | Percentage | เปอร์เซ็นต์ |
| `Settings.coupons.kindFixed` | Fixed amount | จำนวนเงินคงที่ |
| `Settings.coupons.percent` | Percentage off | ลดกี่เปอร์เซ็นต์ |
| `Settings.coupons.percentHelp` | Such as 10 or 12.5. Taken off each of the coupon’s lines after seasonal prices. | เช่น 10 หรือ 12.5 หักจากแต่ละรายการของคูปองหลังคิดราคาตามฤดูกาล |
| `Settings.coupons.amount` | Amount off ({currency}) | จำนวนเงินที่ลด ({currency}) |
| `Settings.coupons.amountHelp` | Off the coupon’s lines together, never more than they come to. Never off a deposit. | หักจากรายการของคูปองรวมกัน ไม่เกินยอดของรายการเหล่านั้น และไม่หักจากเงินมัดจำ |
| `Settings.coupons.products` | Products | สินค้า |
| `Settings.coupons.productsIntro` | The lines it takes money off. A coupon for chosen scooters does not reduce the helmets beside them. | รายการที่คูปองนี้ลดราคา คูปองสำหรับสกู๊ตเตอร์ที่เลือกจะไม่ลดราคาหมวกกันน็อกที่เช่าพร้อมกัน |
| `Settings.coupons.scopeAll` | All products | สินค้าทั้งหมด |
| `Settings.coupons.scopeChosen` | Chosen products | สินค้าที่เลือก |
| `Settings.coupons.search` | Find a product | ค้นหาสินค้า |
| `Settings.coupons.retired` | (retired) | (เลิกใช้แล้ว) |
| `Settings.coupons.valid` | Valid dates | ช่วงวันที่ใช้ได้ |
| `Settings.coupons.validIntro` | The days a booking can be made with it, on the shop’s calendar. Leave empty for any day. | วันที่ทำการจองด้วยคูปองนี้ได้ ตามปฏิทินของร้าน เว้นว่างไว้หากใช้ได้ทุกวัน |
| `Settings.coupons.validFrom` | First day | วันแรก |
| `Settings.coupons.validTo` | Last day | วันสุดท้าย |
| `Settings.coupons.pickup` | Pickup dates | ช่วงวันรับรถ |
| `Settings.coupons.pickupIntro` | The rental must start between these days. Leave empty for any pickup. | การเช่าต้องเริ่มระหว่างวันเหล่านี้ เว้นว่างไว้หากรับรถวันใดก็ได้ |
| `Settings.coupons.pickupFrom` | Pickup from | รับรถตั้งแต่ |
| `Settings.coupons.pickupTo` | Pickup until | รับรถถึง |
| `Settings.coupons.limits` | Limits | เงื่อนไข |
| `Settings.coupons.minDays` | Minimum days | จำนวนวันขั้นต่ำ |
| `Settings.coupons.minDaysHelp` | The rental must be at least this many days. Empty: any length. | ต้องเช่าอย่างน้อยกี่วัน เว้นว่าง: กี่วันก็ได้ |
| `Settings.coupons.minSpend` | Minimum spend ({currency}) | ยอดขั้นต่ำ ({currency}) |
| `Settings.coupons.minSpendHelp` | Counts only this coupon’s own lines, after seasonal prices and before any discount. Empty: no minimum. | นับเฉพาะรายการของคูปองนี้ หลังคิดราคาตามฤดูกาลและก่อนหักส่วนลดใดๆ เว้นว่าง: ไม่มีขั้นต่ำ |
| `Settings.coupons.maxUses` | Total uses | จำนวนครั้งที่ใช้ได้ทั้งหมด |
| `Settings.coupons.maxUsesHelp` | How many bookings can use it, in all. A cancelled booking gives its use back. Empty: no limit. | ใช้ได้กี่การจองทั้งหมด การจองที่ยกเลิกจะคืนสิทธิ์ เว้นว่าง: ไม่จำกัด |
| `Settings.coupons.channels` | Where it can be used | ใช้ได้ที่ไหน |
| `Settings.coupons.channelsIntro` | Choose at least one. | เลือกอย่างน้อยหนึ่งช่องทาง |
| `Settings.coupons.channel_staff` | By staff, at the counter or on the phone | พนักงาน ที่หน้าร้านหรือทางโทรศัพท์ |
| `Settings.coupons.channel_booking_page` | On the shop’s booking page | บนหน้าจองของร้าน |
| `Settings.coupons.channel_marketplace` | On Moto Mangos | บน Moto Mangos |
| `Settings.coupons.combining` | With other discounts | ใช้ร่วมกับส่วนลดอื่น |
| `Settings.coupons.withReturning` | Can be combined with the returning-customer discount | ใช้ร่วมกับส่วนลดลูกค้าเก่าได้ |
| `Settings.coupons.withReturningHelp` | Off: a returning customer gets whichever of the two takes more off. | ปิด: ลูกค้าเก่าจะได้ส่วนลดที่ลดได้มากกว่าระหว่างสองอย่าง |
| `Settings.coupons.withSeason` | Can be used on season discounts | ใช้กับราคาที่ลดตามฤดูกาลได้ |
| `Settings.coupons.withSeasonHelp` | Off: the coupon takes nothing off a rental that a season has already made cheaper. | ปิด: คูปองจะไม่ลดราคาการเช่าที่ลดราคาตามฤดูกาลอยู่แล้ว |
| `Settings.coupons.history.title` | History | ประวัติ |
| `Settings.coupons.history.noValue` | no discount | ไม่มีส่วนลด |
| `Settings.coupons.history.percentOff` | {percent} off | ลด {percent} |
| `Settings.coupons.history.amountOff` | {amount} off | ลด {amount} |
| `Settings.coupons.history.between` | {from} to {to} | {from} ถึง {to} |
| `Settings.coupons.history.fromDay` | from {from} | ตั้งแต่ {from} |
| `Settings.coupons.history.untilDay` | until {to} | จนถึง {to} |
| `Settings.coupons.history.anyDay` | any day | ทุกวัน |
| `Settings.coupons.history.created` | {who} created coupon {code}: {value}, all products | {who} สร้างคูปอง {code}: {value} สินค้าทั้งหมด |
| `Settings.coupons.history.createdChosen` | {who} created coupon {code}: {value}, {count, plural, one {# chosen product} other {# chosen products}} | {who} สร้างคูปอง {code}: {value} สินค้าที่เลือก {count, plural, other {#}} รายการ |
| `Settings.coupons.history.switchedOn` | {who} switched on {code} | {who} เปิด {code} |
| `Settings.coupons.history.switchedOff` | {who} switched off {code} | {who} ปิด {code} |
| `Settings.coupons.history.archived` | {who} archived {code} | {who} เก็บ {code} ถาวร |
| `Settings.coupons.history.restored` | {who} brought back {code} | {who} นำ {code} กลับมา |
| `Settings.coupons.history.allProducts` | {who} set {code} to all products | {who} ตั้ง {code} ให้ใช้กับสินค้าทั้งหมด |
| `Settings.coupons.history.chosenProducts` | {who} set {code} to {count, plural, one {# chosen product} other {# chosen products}} | {who} ตั้ง {code} ให้ใช้กับสินค้าที่เลือก {count, plural, other {#}} รายการ |
| `Settings.coupons.history.codeChanged` | {who} changed the code {from} to {to} | {who} เปลี่ยนรหัส {from} เป็น {to} |
| `Settings.coupons.history.renamed` | {who} named {code} “{name}” | {who} ตั้งชื่อ {code} ว่า “{name}” |
| `Settings.coupons.history.nameCleared` | {who} took the name off {code} | {who} ลบชื่อของ {code} |
| `Settings.coupons.history.valueChanged` | {who} changed {code} from {from} to {to} | {who} เปลี่ยน {code} จาก {from} เป็น {to} |
| `Settings.coupons.history.validDates` | {who} set the valid dates of {code}: {range} | {who} ตั้งช่วงวันที่ใช้ได้ของ {code}: {range} |
| `Settings.coupons.history.pickupDates` | {who} set the pickup dates of {code}: {range} | {who} ตั้งช่วงวันรับรถของ {code}: {range} |
| `Settings.coupons.history.minDays` | {who} set the minimum days of {code} to {days} | {who} ตั้งจำนวนวันขั้นต่ำของ {code} เป็น {days} |
| `Settings.coupons.history.minDaysCleared` | {who} took the minimum days off {code} | {who} ยกเลิกจำนวนวันขั้นต่ำของ {code} |
| `Settings.coupons.history.minSpend` | {who} set the minimum spend of {code} to {amount} | {who} ตั้งยอดขั้นต่ำของ {code} เป็น {amount} |
| `Settings.coupons.history.minSpendCleared` | {who} took the minimum spend off {code} | {who} ยกเลิกยอดขั้นต่ำของ {code} |
| `Settings.coupons.history.maxUses` | {who} set the total uses of {code} to {uses} | {who} ตั้งจำนวนครั้งที่ใช้ได้ของ {code} เป็น {uses} |
| `Settings.coupons.history.maxUsesCleared` | {who} set the total uses of {code} to no limit | {who} ตั้งจำนวนครั้งที่ใช้ได้ของ {code} เป็นไม่จำกัด |
| `Settings.coupons.history.channels` | {who} set where {code} can be used: {channels} | {who} ตั้งช่องทางที่ใช้ {code} ได้: {channels} |
| `Settings.coupons.history.channelsNone` | {who} took every channel off {code} | {who} ยกเลิกทุกช่องทางของ {code} |
| `Settings.coupons.history.channel_staff` | staff | พนักงาน |
| `Settings.coupons.history.channel_booking_page` | booking page | หน้าจอง |
| `Settings.coupons.history.channel_marketplace` | Moto Mangos | Moto Mangos |
| `Settings.coupons.history.withReturningOn` | {who} let {code} be combined with the returning-customer discount | {who} ให้ {code} ใช้ร่วมกับส่วนลดลูกค้าเก่าได้ |
| `Settings.coupons.history.withReturningOff` | {who} stopped {code} being combined with the returning-customer discount | {who} ไม่ให้ {code} ใช้ร่วมกับส่วนลดลูกค้าเก่า |
| `Settings.coupons.history.withSeasonOn` | {who} let {code} be used on season discounts | {who} ให้ {code} ใช้กับราคาที่ลดตามฤดูกาลได้ |
| `Settings.coupons.history.withSeasonOff` | {who} stopped {code} being used on season discounts | {who} ไม่ให้ {code} ใช้กับราคาที่ลดตามฤดูกาล |
| `Settings.pricing.coupons.help` | Off: no code takes anything off, on any channel. Coupons are made in Settings › Coupons. | ปิด: ไม่มีรหัสใดลดราคาได้ในทุกช่องทาง สร้างคูปองได้ที่การตั้งค่า › คูปอง |
| `Settings.pricing.returning.title` | Returning-customer discount | ส่วนลดลูกค้าเก่า |
| `Settings.pricing.returning.intro` | Taken off rentals automatically for a customer who has rented here before. Not off items for sale or services, and not stopped by the coupons switch. | หักจากค่าเช่าโดยอัตโนมัติสำหรับลูกค้าที่เคยเช่าที่ร้านมาก่อน ไม่หักจากสินค้าขายหรือบริการ และไม่ขึ้นกับสวิตช์รับคูปอง |
| `Settings.pricing.returning.label` | Give returning customers a discount | ให้ส่วนลดแก่ลูกค้าเก่า |
| `Settings.pricing.returning.percent` | Percentage off | ลดกี่เปอร์เซ็นต์ |
| `Settings.pricing.returning.percentHelp` | Such as 10 or 12.5. | เช่น 10 หรือ 12.5 |
| `Settings.pricing.returning.rentals` | Completed rentals needed | จำนวนการเช่าที่เสร็จสิ้นแล้วที่ต้องมี |
| `Settings.pricing.returning.rentalsHelp` | How many rentals at this shop make a customer “returning”. Usually 1. | ต้องเช่าที่ร้านนี้กี่ครั้งจึงนับเป็น “ลูกค้าเก่า” ปกติคือ 1 |
| `FormErrors.couponInvalidCode` | Use only the letters A to Z and the numbers 0 to 9, up to 40 of them (spaces are taken out). Thai letters and full-width characters (such as Ａ or ０) can’t be used in a code. | ใช้ได้เฉพาะตัวอักษร A ถึง Z และตัวเลข 0 ถึง 9 ไม่เกิน 40 ตัว (ระบบตัดช่องว่างออก) ใช้อักษรไทยและอักขระแบบเต็มความกว้าง (เช่น Ａ หรือ ０) ในรหัสไม่ได้ |
| `FormErrors.couponCodeTaken` | Another coupon already uses the code {code}. Archive it first, or choose another code. | มีคูปองอื่นใช้รหัส {code} อยู่แล้ว เก็บคูปองนั้นถาวรก่อน หรือเลือกรหัสอื่น |
| `FormErrors.couponCodeTakenBy` | The coupon “{name}” already uses the code {code}. Archive it first, or choose another code. | คูปอง “{name}” ใช้รหัส {code} อยู่แล้ว เก็บคูปองนั้นถาวรก่อน หรือเลือกรหัสอื่น |
| `FormErrors.couponOnlyOwnerOrManager` | Only an owner or a manager can change coupons. | เฉพาะเจ้าของหรือผู้จัดการเท่านั้นที่เปลี่ยนคูปองได้ |
| `FormErrors.couponInvalid` | Check the coupon’s details and save again. | ตรวจสอบรายละเอียดของคูปองแล้วบันทึกอีกครั้ง |
| `FormErrors.couponNotFound` | This coupon no longer exists. Reload the page. | ไม่มีคูปองนี้แล้ว โปรดโหลดหน้าใหม่ |
| `FormErrors.couponProductNotFound` | One of the chosen products no longer exists. Reload the page and choose again. | สินค้าที่เลือกบางรายการไม่มีอยู่แล้ว โปรดโหลดหน้าใหม่แล้วเลือกอีกครั้ง |
| `FormErrors.couponTryAgain` | Someone is making a booking with this coupon right now, so nothing was saved. Please save again. | มีผู้กำลังจองด้วยคูปองนี้อยู่ จึงยังไม่ได้บันทึก โปรดบันทึกอีกครั้ง |
| `FormErrors.couponPercentTooLarge` | At most 100%. | สูงสุด 100% |
| `FormErrors.couponAmountZero` | Enter an amount above 0. | กรอกจำนวนเงินมากกว่า 0 |
| `FormErrors.couponNoProducts` | Choose at least one product, or All products. | เลือกสินค้าอย่างน้อยหนึ่งรายการ หรือสินค้าทั้งหมด |
| `FormErrors.couponDatesOrder` | The last day is before the first. | วันสุดท้ายอยู่ก่อนวันแรก |
| `FormErrors.couponMinDaysRange` | Enter a whole number of days from 1 to 1,000, or leave it empty. | กรอกจำนวนวันเป็นจำนวนเต็มตั้งแต่ 1 ถึง 1,000 หรือเว้นว่างไว้ |
| `FormErrors.couponMaxUsesRange` | Enter a whole number from 1, or leave it empty for no limit. | กรอกจำนวนเต็มตั้งแต่ 1 ขึ้นไป หรือเว้นว่างไว้หากไม่จำกัด |
| `FormErrors.couponNoChannels` | Choose at least one place this code can be used. | เลือกช่องทางที่ใช้รหัสนี้ได้อย่างน้อยหนึ่งช่องทาง |
| `FormErrors.returningPercentRequired` | Enter the percentage to switch the discount on. | กรอกเปอร์เซ็นต์เพื่อเปิดส่วนลดนี้ |
| `FormErrors.returningRentalsRange` | Enter a whole number from 1 to 1,000. | กรอกจำนวนเต็มตั้งแต่ 1 ถึง 1,000 |
| `FormErrors.hold_expired` | This hold has run out; make the booking again. | การกันไว้นี้หมดเวลาแล้ว โปรดทำการจองใหม่ |
| `FormErrors.coupon_not_valid` | This coupon can’t be used right now; send it again. | ใช้คูปองนี้ไม่ได้ในขณะนี้ โปรดส่งอีกครั้ง |
| `FormErrors.coupon_used_up` | This coupon has been used as many times as it allows, so nothing was booked. Send the booking again without the code. | คูปองนี้ถูกใช้ครบจำนวนแล้ว จึงยังไม่ได้จอง โปรดส่งการจองอีกครั้งโดยไม่ใส่รหัส |
| `Pricing.check.extras` | Extras taken with it | ของเสริมที่เช่าพร้อมกัน |
| `Pricing.check.extraIncluded` | {count} included with each | รวมให้ {count} ต่อคัน |
| `Pricing.check.extraLine` | {name} × {count} | {name} × {count} |
| `Pricing.check.extraLineIncluded` | {count} of them included | รวมให้ {count} |
| `Pricing.check.coupon` | Coupon code | รหัสคูปอง |
| `Pricing.check.couponApply` | Apply | ใช้ |
| `Pricing.check.couponChecking` | Checking… | กำลังตรวจสอบ… |
| `Pricing.check.couponRemove` | Remove the code | ลบรหัส |
| `Pricing.check.returning` | Returning customer | ลูกค้าเก่า |
| `Pricing.check.returningHelp` | {percent} off rentals for a customer with {count, plural, one {# completed rental} other {# completed rentals}} here. | ลด {percent} จากค่าเช่าสำหรับลูกค้าที่เช่าที่ร้านนี้เสร็จสิ้นแล้ว {count, plural, other {#}} ครั้ง |
| `Pricing.check.returningOff` | The shop’s returning-customer discount is off (Settings › Pricing and tax). | ส่วนลดลูกค้าเก่าของร้านปิดอยู่ (การตั้งค่า › ราคาและภาษี) |
| `Pricing.check.breakdown` | Price breakdown | รายละเอียดราคา |
| `Pricing.check.discountReturning` | Returning-customer discount | ส่วนลดลูกค้าเก่า |
| `Pricing.check.discountCoupon` | Coupon {code} | คูปอง {code} |
| `Pricing.coupon.lookupFailed` | The code couldn’t be checked. Please try again. | ตรวจสอบรหัสไม่ได้ โปรดลองอีกครั้ง |
| `Pricing.coupon.applied` | Coupon {code} applied. | ใช้คูปอง {code} แล้ว |
| `Pricing.coupon.appliedInstead` | Coupon {code} applied. It can’t be combined with the returning-customer discount, and the larger discount applies: the coupon takes more off. | ใช้คูปอง {code} แล้ว คูปองนี้ใช้ร่วมกับส่วนลดลูกค้าเก่าไม่ได้ จึงใช้ส่วนลดที่มากกว่า: คูปองลดได้มากกว่า |
| `Pricing.coupon.notApplied.takesNothing` | Coupon {code} not applied: there is nothing left for it to take off. | ไม่ได้ใช้คูปอง {code}: ไม่มียอดเหลือให้ลด |
| `Pricing.coupon.notApplied.returningIsLarger` | Coupon {code} not applied: it can’t be combined with the returning-customer discount, and the larger discount applies. The returning-customer discount takes off at least as much. The code isn’t used up. | ไม่ได้ใช้คูปอง {code}: คูปองนี้ใช้ร่วมกับส่วนลดลูกค้าเก่าไม่ได้ จึงใช้ส่วนลดที่มากกว่า ส่วนลดลูกค้าเก่าลดได้เท่ากันหรือมากกว่า รหัสนี้จึงยังไม่ถูกใช้ |
| `Pricing.coupon.refused.couponsOff` | Not applied: the shop doesn’t accept coupons. Switch on “Accept coupons” in Settings › Pricing and tax. | ไม่ได้ใช้: ร้านไม่รับคูปอง เปิด “รับคูปอง” ได้ที่การตั้งค่า › ราคาและภาษี |
| `Pricing.coupon.refused.unknown` | Not applied: no coupon has this code. | ไม่ได้ใช้: ไม่มีคูปองที่ใช้รหัสนี้ |
| `Pricing.coupon.refused.notActive` | Not applied: this coupon is switched off or archived. | ไม่ได้ใช้: คูปองนี้ปิดอยู่หรือถูกเก็บถาวร |
| `Pricing.coupon.refused.wrongChannel` | Not applied: this coupon can’t be used by staff. | ไม่ได้ใช้: พนักงานใช้คูปองนี้ไม่ได้ |
| `Pricing.coupon.refused.tooEarly` | Not applied: this coupon can be used from {from}. | ไม่ได้ใช้: คูปองนี้ใช้ได้ตั้งแต่ {from} |
| `Pricing.coupon.refused.expired` | Not applied: this coupon could be used until {to}. | ไม่ได้ใช้: คูปองนี้ใช้ได้ถึง {to} |
| `Pricing.coupon.refused.usedUp` | Not applied: this coupon has been used as many times as it allows. | ไม่ได้ใช้: คูปองนี้ถูกใช้ครบจำนวนแล้ว |
| `Pricing.coupon.refused.customerUsedUp` | Not applied: this customer has used this coupon as many times as it allows. | ไม่ได้ใช้: ลูกค้ารายนี้ใช้คูปองนี้ครบจำนวนแล้ว |
| `Pricing.coupon.refused.notTheseProducts` | Not applied: this coupon isn’t for these products, or it can’t be used on a season discount. | ไม่ได้ใช้: คูปองนี้ไม่ได้ใช้กับสินค้าเหล่านี้ หรือใช้กับราคาที่ลดตามฤดูกาลไม่ได้ |
| `Pricing.coupon.refused.wrongDates` | Not applied: the pickup isn’t inside this coupon’s pickup dates. | ไม่ได้ใช้: วันรับรถไม่อยู่ในช่วงวันรับรถของคูปองนี้ |
| `Pricing.coupon.refused.wrongDatesBetween` | Not applied: the pickup must be from {from} to {to}. | ไม่ได้ใช้: ต้องรับรถระหว่าง {from} ถึง {to} |
| `Pricing.coupon.refused.wrongDatesFrom` | Not applied: the pickup must be on or after {from}. | ไม่ได้ใช้: ต้องรับรถตั้งแต่ {from} |
| `Pricing.coupon.refused.wrongDatesUntil` | Not applied: the pickup must be on or before {to}. | ไม่ได้ใช้: ต้องรับรถไม่เกิน {to} |
| `Pricing.coupon.refused.tooShort` | Not applied: the rental must be at least {days, plural, one {# day} other {# days}}. | ไม่ได้ใช้: ต้องเช่าอย่างน้อย {days, plural, other {#}} วัน |
| `Pricing.coupon.refused.belowMinimum` | Not applied: this coupon’s products must come to at least {amount} after seasonal prices. | ไม่ได้ใช้: สินค้าของคูปองนี้ต้องมียอดอย่างน้อย {amount} หลังคิดราคาตามฤดูกาล |

**After the review of PR 50 (18 Nov 2026):** new or changed lines.

| Key | English | Thai |
| --- | --- | --- |
| `FormErrors.couponInvalidAmount` | Enter an amount such as 200 or 1,234.50. Use a dot for decimals; a comma only between thousands (1,000). No spaces, and no more decimal places than the currency has. | กรอกจำนวนเงิน เช่น 200 หรือ 1,234.50 ใช้จุดสำหรับทศนิยม ใช้จุลภาคเฉพาะคั่นหลักพัน (1,000) ห้ามเว้นวรรค และทศนิยมต้องไม่เกินที่สกุลเงินนี้มี |
| `FormErrors.couponInvalidPercent` | Enter a percentage such as 10 or 12.5. Use a dot for decimals, not a comma. | กรอกเปอร์เซ็นต์ เช่น 10 หรือ 12.5 ใช้จุดสำหรับทศนิยม ไม่ใช่จุลภาค |
| `FormErrors.couponAmountTooLong` | That amount is too long: 18 digits at most. | จำนวนเงินยาวเกินไป: ไม่เกิน 18 หลัก |
| `Settings.coupons.amountHelp` | Off the coupon’s lines together, never more than they come to. Never off a deposit. Use a dot for decimals. | หักจากรายการของคูปองรวมกัน ไม่เกินยอดของรายการเหล่านั้น และไม่หักจากเงินมัดจำ ใช้จุดสำหรับทศนิยม |

## Phase 2, stage 10: review follow-ups (18 Nov 2026)

Four lines changed; none is new. Two keys are gone.

**One number rule on every screen.** The coupon form's wording for a mistyped amount or percentage (reviewed under "After the review of PR 50", above) is now the wording of the shared keys, because every screen reads numbers the same way: a dot for decimals, a comma only between thousands. The Thai text is the coupon form's, unchanged; only the keys it sits under are new. It now shows on seasons, price lists, Settings › Pricing and tax (deposit, rounding step, the returning-customer percentage), fleet costs and prices, and coupons.

**Full-width letters and numbers in a coupon code** (Ａ, ０) are now read as the plain ones, so the two code messages no longer say they can't be used.

| Key | English | Thai |
| --- | --- | --- |
| `FormErrors.invalidMoney` | Enter an amount such as 200 or 1,234.50. Use a dot for decimals; a comma only between thousands (1,000). No spaces, and no more decimal places than the currency has. | กรอกจำนวนเงิน เช่น 200 หรือ 1,234.50 ใช้จุดสำหรับทศนิยม ใช้จุลภาคเฉพาะคั่นหลักพัน (1,000) ห้ามเว้นวรรค และทศนิยมต้องไม่เกินที่สกุลเงินนี้มี |
| `FormErrors.invalidPercent` | Enter a percentage such as 10 or 12.5. Use a dot for decimals, not a comma. | กรอกเปอร์เซ็นต์ เช่น 10 หรือ 12.5 ใช้จุดสำหรับทศนิยม ไม่ใช่จุลภาค |
| `FormErrors.couponInvalidCode` | Use only the letters A to Z and the numbers 0 to 9, up to 40 of them. Spaces are taken out, and full-width letters and numbers (such as Ａ or ０) are read as A or 0. Thai letters can’t be used in a code. | ใช้ได้เฉพาะตัวอักษร A ถึง Z และตัวเลข 0 ถึง 9 ไม่เกิน 40 ตัว ระบบตัดช่องว่างออก และอ่านตัวอักษรและตัวเลขแบบเต็มความกว้าง (เช่น Ａ หรือ ０) เป็น A หรือ 0 ใช้อักษรไทยในรหัสไม่ได้ |
| `Settings.coupons.codeCantSave` | This code can’t be saved: use only the letters A to Z and the numbers 0 to 9. Thai letters can’t be used. | บันทึกรหัสนี้ไม่ได้: ใช้ได้เฉพาะตัวอักษร A ถึง Z และตัวเลข 0 ถึง 9 ใช้อักษรไทยไม่ได้ |

**Removed:** `FormErrors.couponInvalidAmount` and `FormErrors.couponInvalidPercent` (their text moved to the two shared keys above), and `Settings.coupons.usesUnknown` ("Uses: not shown (its code is used by a newer coupon)": an archived coupon now always shows its own uses).

**Before stage 10 the two shared keys read:** `FormErrors.invalidMoney` "Enter an amount, such as 45000 or 45000.50." / "กรอกจำนวนเงิน เช่น 45000 หรือ 45000.50", and `FormErrors.invalidPercent` "Enter a percentage such as 20 or 12.5." / "กรอกเปอร์เซ็นต์ เช่น 20 หรือ 12.5".

### After the review of PR 51 (19 Nov 2026)

Four lines reworded and three new. The four are the refusals on the screens where a comma or a space stopped being accepted in this stage (price lists, multipliers, buffer hours): each now says the rule, as `FormErrors.invalidMoney` already did. The three new lines are for refusals that showed the general "Couldn't save. Please try again." before: a renewal record or a week of opening hours the database refuses, and a location that has been removed since the page was loaded.

| Key | English | Thai |
| --- | --- | --- |
| `FormErrors.invalidHours` | Enter the hours as a number, like 2 or 0.5 (168 at most). Use a dot for decimals; a comma only separates thousands, so 0,5 is not read as a half. | กรอกจำนวนชั่วโมงเป็นตัวเลข เช่น 2 หรือ 0.5 (ไม่เกิน 168) ใช้จุดสำหรับทศนิยม จุลภาคใช้คั่นหลักพันเท่านั้น จึงไม่อ่าน 0,5 เป็นครึ่งชั่วโมง |
| `Pricing.quick.invalid` | Enter an amount above 0, such as 300 or 1,300.50. Use a dot for decimals; a comma only between thousands (1,000). No spaces. | กรอกราคาที่มากกว่า 0 เช่น 300 หรือ 1,300.50 ใช้จุดสำหรับทศนิยม ใช้จุลภาคเฉพาะคั่นหลักพัน (1,000) ห้ามเว้นวรรค |
| `Pricing.quick.invalidMultiplier` | Enter a multiplier above 0, such as 3 or 1.1666. Use a dot for decimals; a comma only between thousands (1,000). | กรอกตัวคูณที่มากกว่า 0 เช่น 3 หรือ 1.1666 ใช้จุดสำหรับทศนิยม ใช้จุลภาคเฉพาะคั่นหลักพัน (1,000) |
| `Pricing.grid.invalidDays` | A day typed by hand isn't a valid price. Use a dot for decimals; a comma only between thousands (1,000). No spaces. | มีวันที่แก้เองซึ่งไม่ใช่ราคาที่ถูกต้อง ใช้จุดสำหรับทศนิยม ใช้จุลภาคเฉพาะคั่นหลักพัน (1,000) ห้ามเว้นวรรค |
| `FormErrors.invalid_renewal` | This record couldn’t be saved. Check its type, its dates and its cost. | บันทึกรายการนี้ไม่ได้ กรุณาตรวจประเภท วันที่ และค่าใช้จ่าย |
| `FormErrors.invalid_hours` | These opening hours couldn’t be saved. Check each day’s times: a day closes after it opens. | บันทึกเวลาเปิดทำการไม่ได้ กรุณาตรวจเวลาของแต่ละวัน เวลาปิดต้องหลังเวลาเปิด |
| `FormErrors.location_not_found` | This location is no longer here. Reload the page. | ไม่พบสาขานี้แล้ว กรุณาโหลดหน้าใหม่ |

**Before this change the four read:** "Enter the hours as a number, like 2 or 0.5 (168 at most)." / "กรอกจำนวนชั่วโมงเป็นตัวเลข เช่น 2 หรือ 0.5 (ไม่เกิน 168)"; "Enter an amount above 0, such as 300 or 300.50." / "กรอกราคาที่มากกว่า 0 เช่น 300 หรือ 300.50"; "Enter a multiplier above 0, such as 3 or 1.1666." / "กรอกตัวคูณที่มากกว่า 0 เช่น 3 หรือ 1.1666"; "A day typed by hand isn't a valid price." / "มีวันที่แก้เองซึ่งไม่ใช่ราคาที่ถูกต้อง".

## Phase 2, stage 11: wrap-up (20 Nov 2026)

New and changed Thai lines on the branch `platform/phase-2-stage-11-wrap-up`: the Price check tab (เช็กราคา; it replaces the New order tab until Phase 3), Settings › Booking rules (กฎการจอง), the Bookings section on a vehicle's page, the Moto Mangos tab's notice line, the coupon refusals for the booking page and Moto Mangos, and the gear form's line about prices. Claude's translations; please check. Words chosen: เช็กราคา (price check), กฎการจอง (booking rules), แจ้งล่วงหน้า (notice), จองเกิน (overbooking), การจองที่ขาดรถ (a shortage), กันไว้ (held), หน้าจองของร้าน (your booking page), walk-in kept in English as staff say it. Gone: `NewOrder.dates`, `NewOrder.bike`, `NewOrder.customer`, `NewOrder.extras`, `NewOrder.price`, `NewOrder.sign`, `NewOrder.pay` (the placeholder steps), `Products.general.pricesLater` (now `pricesAfterSave`).

| Key | English | Thai |
| --- | --- | --- |
| `NewOrder.title` | Price check | เช็กราคา |
| `NewOrder.intro` | See what is free and what it costs for any dates, as a booking from the counter, your booking page or Moto Mangos would. | ดูว่ามีรถว่างอะไรบ้างและราคาเท่าไรในวันที่ต้องการ แบบเดียวกับการจองจากหน้าร้าน หน้าจองของร้าน หรือ Moto Mangos |
| `NewOrder.nothingBooked` | This only checks. Nothing is booked or held, and no coupon use is counted. Making orders comes in Phase 3. | หน้านี้ใช้เช็กเท่านั้น ไม่มีการจองหรือกันรถไว้ และไม่นับการใช้คูปอง การสร้างออเดอร์จะมาในเฟส 3 |
| `NewOrder.noLocation` | Add a location first. | เพิ่มสาขาก่อน |
| `NewOrder.location` | Location | สาขา |
| `NewOrder.pickup` | Pickup | รับรถ |
| `NewOrder.return` | Return | คืนรถ |
| `NewOrder.channel` | Booked from | จองจาก |
| `NewOrder.channelHelp` | Each way of booking has its own rules: your minimum notice applies online only, and a coupon can be for some of them. | แต่ละช่องทางมีกฎของตัวเอง: การแจ้งล่วงหน้าขั้นต่ำใช้กับการจองออนไลน์เท่านั้น และคูปองอาจใช้ได้เฉพาะบางช่องทาง |
| `NewOrder.channels.walk_in` | The counter | หน้าร้าน |
| `NewOrder.channels.booking_page` | Your booking page | หน้าจองของร้าน |
| `NewOrder.channels.marketplace` | Moto Mangos | Moto Mangos |
| `NewOrder.check` | Check | เช็ก |
| `NewOrder.badDates` | The return must be after the pickup. | เวลาคืนรถต้องอยู่หลังเวลารับรถ |
| `NewOrder.noProducts` | Nothing to rent at this location yet. | สาขานี้ยังไม่มีอะไรให้เช่า |
| `NewOrder.results` | Free for these dates: {channel} | ว่างในวันที่เลือก: {channel} |
| `NewOrder.seePrice` | Price | ราคา |
| `NewOrder.priceFor` | {name}: price from {channel} | {name}: ราคาเมื่อจองจาก{channel} |
| `NewOrder.count.free` | {free} of {stock} free | ว่าง {free} จาก {stock} |
| `NewOrder.count.service` | A service: nothing to count | บริการ: ไม่ต้องนับจำนวน |
| `NewOrder.refused.tooShort` | Too short: at least {min, plural, one {# day} other {# days}} on this channel. | สั้นเกินไป: ช่องทางนี้ต้องเช่าอย่างน้อย {min, plural, other {# วัน}} |
| `NewOrder.refused.tooSoon` | Too soon: the earliest pickup on this channel is {when}. | เร็วเกินไป: ช่องทางนี้รับรถได้เร็วที่สุด {when} |
| `NewOrder.refused.closedPickup` | Closed at the pickup time. | ร้านปิดในเวลารับรถ |
| `NewOrder.refused.closedReturn` | Closed at the return time. | ร้านปิดในเวลาคืนรถ |
| `NewOrder.refused.noHours` | This location has no opening hours, so it takes no online bookings. | สาขานี้ยังไม่ได้ตั้งเวลาเปิดปิด จึงไม่รับการจองออนไลน์ |
| `NewOrder.refused.notListed` | Not listed on Moto Mangos. | ไม่ได้ลงขายบน Moto Mangos |
| `NewOrder.refused.noneFree` | None free for these dates. | ไม่มีว่างในวันที่เลือก |
| `NewOrder.refused.noneFreeShortage` | None free. Overbooking is on, so staff could still save it as a shortage. | ไม่มีว่าง แต่เปิดการจองเกินไว้ พนักงานจึงยังบันทึกเป็นการจองที่ขาดรถได้ |
| `Settings.nav.bookingRules` | Booking rules | กฎการจอง |
| `Settings.bookingRules.title` | Booking rules | กฎการจอง |
| `Settings.bookingRules.intro` | How far ahead bookings must be made, how short a rental can be, the time kept free around a rental, and how long a booking is held while someone pays. | ต้องจองล่วงหน้านานเท่าไร เช่าสั้นที่สุดได้กี่วัน เวลาที่เว้นว่างไว้ก่อนและหลังการเช่า และจะกันการจองไว้นานเท่าไรระหว่างที่ลูกค้าชำระเงิน |
| `Settings.bookingRules.shop.title` | The whole shop | ทั้งร้าน |
| `Settings.bookingRules.shop.intro` | These apply at every location. | ใช้กับทุกสาขา |
| `Settings.bookingRules.shop.overbooking` | Allow overbooking | อนุญาตให้จองเกิน |
| `Settings.bookingRules.shop.overbookingHelp` | On: when every vehicle is taken, staff can still save a booking. It is saved as a shortage, waiting for a vehicle to be assigned, and you must find one before pickup. Bookings made online are never overbooked. | เปิด: เมื่อรถถูกจองหมดแล้ว พนักงานยังบันทึกการจองได้ โดยบันทึกเป็นการจองที่ขาดรถ รอให้จัดรถให้ และคุณต้องหารถให้ได้ก่อนวันรับรถ การจองออนไลน์จะไม่มีวันจองเกิน |
| `Settings.bookingRules.shop.hold` | Hold length (minutes) | ระยะเวลากันการจอง (นาที) |
| `Settings.bookingRules.shop.holdHelp` | How long a booking keeps its vehicle while the customer pays: 5 to 60 minutes. | การจองจะกันรถไว้นานเท่าไรระหว่างที่ลูกค้าชำระเงิน: 5 ถึง 60 นาที |
| `Settings.bookingRules.shop.bufferBefore` | Time free before (hours) | เวลาว่างก่อนเช่า (ชั่วโมง) |
| `Settings.bookingRules.shop.bufferAfter` | Time free after (hours) | เวลาว่างหลังเช่า (ชั่วโมง) |
| `Settings.bookingRules.shop.bufferHelp` | For vehicles that have no time of their own. Blank is none; up to 168 hours. | ใช้กับรถที่ไม่ได้ตั้งเวลาของตัวเองไว้ เว้นว่างคือไม่มี สูงสุด 168 ชั่วโมง |
| `Settings.bookingRules.location.title` | Your location | สาขาของคุณ |
| `Settings.bookingRules.location.titleNamed` | Location: {name} | สาขา: {name} |
| `Settings.bookingRules.location.intro` | Blank is no rule. Bookings staff make in the app need no notice. | เว้นว่างคือไม่มีกฎ การจองที่พนักงานทำในแอปไม่ต้องแจ้งล่วงหน้า |
| `Settings.bookingRules.location.notice` | Minimum notice (hours) | แจ้งล่วงหน้าอย่างน้อย (ชั่วโมง) |
| `Settings.bookingRules.location.noticeHelp` | How long before pickup an online booking must be made: 0 to 720 hours. | การจองออนไลน์ต้องทำก่อนเวลารับรถนานเท่าไร: 0 ถึง 720 ชั่วโมง |
| `Settings.bookingRules.location.cutoff` | Cut-off before closing (minutes) | ปิดรับก่อนร้านปิด (นาที) |
| `Settings.bookingRules.location.cutoffHelp` | For “Ride today” on Moto Mangos: no new same-day booking this long before you close. 0 to 1,440 minutes. | สำหรับ “ขี่วันนี้” บน Moto Mangos: ไม่รับการจองวันเดียวกันใหม่ในช่วงเวลานี้ก่อนร้านปิด 0 ถึง 1,440 นาที |
| `Settings.bookingRules.location.minDaysAdvance` | Minimum days, booked ahead | จำนวนวันขั้นต่ำ จองล่วงหน้า |
| `Settings.bookingRules.location.minDaysAdvanceHelp` | The shortest rental for a booking made before the day: 1 to 365 days. | การเช่าสั้นที่สุดสำหรับการจองล่วงหน้า: 1 ถึง 365 วัน |
| `Settings.bookingRules.location.minDaysWalkin` | Minimum days, walk-in | จำนวนวันขั้นต่ำ ลูกค้า walk-in |
| `Settings.bookingRules.location.minDaysWalkinHelp` | The shortest rental for a customer at the counter, or “Ride today”: 1 to 365 days. | การเช่าสั้นที่สุดสำหรับลูกค้าที่หน้าร้าน หรือ “ขี่วันนี้”: 1 ถึง 365 วัน |
| `Settings.bookingRules.vehicles.title` | Vehicles | รถ |
| `Settings.bookingRules.vehicles.intro` | A vehicle's own minimum days, in place of its location's. Blank uses the location's rule. | จำนวนวันขั้นต่ำของรถแต่ละรุ่น ใช้แทนของสาขา เว้นว่างคือใช้กฎของสาขา |
| `Settings.bookingRules.vehicles.none` | No vehicle products yet. | ยังไม่มีสินค้าประเภทรถ |
| `Settings.bookingRules.vehicles.advance` | Booked ahead (days) | จองล่วงหน้า (วัน) |
| `Settings.bookingRules.vehicles.walkin` | Walk-in (days) | walk-in (วัน) |
| `FormErrors.bookingRulesHold` | Enter a hold length from 5 to 60 minutes. | ใส่ระยะเวลากันการจอง 5 ถึง 60 นาที |
| `FormErrors.bookingRulesNotice` | Enter whole hours from 0 to 720, or leave it blank. | ใส่จำนวนชั่วโมงเต็ม 0 ถึง 720 หรือเว้นว่าง |
| `FormErrors.bookingRulesCutoff` | Enter whole minutes from 0 to 1,440, or leave it blank. | ใส่จำนวนนาทีเต็ม 0 ถึง 1,440 หรือเว้นว่าง |
| `FormErrors.bookingRulesMinDays` | Enter whole days from 1 to 365, or leave it blank. | ใส่จำนวนวันเต็ม 1 ถึง 365 หรือเว้นว่าง |
| `FormErrors.bookingRulesOwnerOrManager` | Only an owner or a manager can change the booking rules. | เฉพาะเจ้าของหรือผู้จัดการเท่านั้นที่เปลี่ยนกฎการจองได้ |
| `FormErrors.bookingRulesInvalid` | These rules couldn't be saved as they were sent. Reload the page and try again. | บันทึกกฎเหล่านี้ไม่ได้ตามที่ส่งมา โหลดหน้าใหม่แล้วลองอีกครั้ง |
| `FormErrors.bookingRulesVehicleGone` | One of these vehicles no longer exists. Reload the page. | รถคันหนึ่งในรายการนี้ไม่มีอยู่แล้ว โหลดหน้าใหม่ |
| `FormErrors.bookingRulesTryAgain` | Someone is saving a booking right now, so nothing was saved. Please save again. | มีคนกำลังบันทึกการจองอยู่ จึงยังไม่ได้บันทึกอะไร กรุณาบันทึกอีกครั้ง |
| `Fleet.motoMangos.shopNotice` | Bookings need {hours, plural, one {# hour} other {# hours}}: your shop's minimum notice. | การจองต้องแจ้งล่วงหน้า {hours, plural, other {# ชั่วโมง}}: ตามการแจ้งล่วงหน้าขั้นต่ำของร้าน |
| `Fleet.bookings.title` | Bookings | การจอง |
| `Fleet.bookings.intro` | The bookings this vehicle is set aside for. Times are {zone} time. Bookings are made and changed from orders, which come in Phase 3. | การจองที่กันรถคันนี้ไว้ เวลาเป็นเวลา {zone} การสร้างและแก้ไขการจองทำจากออเดอร์ ซึ่งจะมาในเฟส 3 |
| `Fleet.bookings.none` | No bookings now or coming up. | ไม่มีการจองตอนนี้หรือที่จะมาถึง |
| `Fleet.bookings.range` | {from} to {to} | {from} ถึง {to} |
| `Fleet.bookings.held` | Held until {until}, while the customer pays | กันไว้ถึง {until} ระหว่างที่ลูกค้าชำระเงิน |
| `Fleet.bookings.heldNoEnd` | Held while the customer pays | กันไว้ระหว่างที่ลูกค้าชำระเงิน |
| `Fleet.bookings.booked` | Booked | จองแล้ว |
| `Fleet.bookings.out` | Out with the customer | อยู่กับลูกค้า |
| `Fleet.bookings.overdue` | Out and overdue: still blocked until it comes back | ยังไม่คืนและเลยกำหนด: ยังกันไว้จนกว่าจะคืน |
| `Fleet.bookings.returned` | Returned | คืนแล้ว |
| `Fleet.bookings.past` | Earlier bookings | การจองก่อนหน้า |
| `Products.general.pricesAfterSave` | Once it is saved, set its price on its Pricing tab. Selling items comes with orders. | เมื่อบันทึกแล้ว ตั้งราคาได้ที่แท็บราคาของสินค้านี้ ส่วนการขายสินค้าจะมาพร้อมระบบออเดอร์ |
| `Pricing.coupon.refused.wrongChannelBookingPage` | Not applied: this coupon can’t be used on your booking page. | ไม่ได้ใช้: ใช้คูปองนี้ในหน้าจองของร้านไม่ได้ |
| `Pricing.coupon.refused.wrongChannelMarketplace` | Not applied: this coupon can’t be used on Moto Mangos. | ไม่ได้ใช้: ใช้คูปองนี้บน Moto Mangos ไม่ได้ |
| `NewOrder.refused.capReached` | Moto Mangos has used all the units you list there for these dates. | Moto Mangos ใช้จำนวนรถที่คุณลงขายไว้ครบแล้วในวันที่เลือก |
| `Fleet.bookings.ranOut` | Hold ran out | การกันรถหมดเวลาแล้ว |
| `Nav.new-order` | Price check | เช็กราคา |

## Price check: compact layout (20 Nov 2026)

New and changed Thai lines on the branch `platform/price-check-compact`: the Price check tab is now one card with one search box (the owner, 20 Nov 2026: "a compact price checker"). Claude's translations; please check. Words chosen: ล่าสุด (recent, for the quick buttons of the last products looked at), จำนวนที่ว่าง (how many are free: neutral, since gear is not counted in คัน). Gone: `NewOrder.intro`, `NewOrder.channelHelp`, `NewOrder.results`, `NewOrder.seePrice` (the screen has no list of products and no Price buttons now).

| Key | English | Thai |
| --- | --- | --- |
| `NewOrder.nothingBooked` | Only a check: nothing is booked or held, and no coupon use is counted. | ใช้เช็กเท่านั้น: ไม่มีการจองหรือกันรถไว้ และไม่นับการใช้คูปอง |
| `NewOrder.search` | Product | สินค้า |
| `NewOrder.searchPlaceholder` | Find a product: name, kind or category | ค้นหาสินค้า: ชื่อ ประเภท หรือหมวดหมู่ |
| `NewOrder.noMatch` | Nothing matches “{query}”. | ไม่พบสินค้าที่ตรงกับ “{query}” |
| `NewOrder.recent` | Recent | ล่าสุด |
| `NewOrder.pickHint` | Find a product to see how many are free and its price for these dates. | ค้นหาสินค้าเพื่อดูจำนวนที่ว่างและราคาในวันที่เลือก |
| `NewOrder.pickHintCounts` | Find a product to see how many are free for these dates. | ค้นหาสินค้าเพื่อดูจำนวนที่ว่างในวันที่เลือก |
| `Pricing.check.more` | Quantity and extras | จำนวนและของเสริม |
| `Pricing.check.moreQuantity` | Quantity | จำนวน |

## Phase 3, stage 1: unit lock rules (23 Nov 2026)

One changed and one new Thai line on the branch `platform/phase-3-stage-1-unit-locks`. Since migration `20261123000100`, approving a model connects the product to the Moto Mangos list and no longer lists it: the shop switches its listing on itself (the owner, 20 and 23 Nov 2026). The English is final. **The Thai is Claude's provisional line; please check.** Words chosen: เปิดการลงประกาศ (switch the listing on, after `Fleet.motoMangos.list`, "ลงประกาศสินค้านี้บน Moto Mangos"), ได้รับอนุมัติ (approved, as in `Fleet.motoMangos.listingLocked`).

| Key | English | Thai |
| --- | --- | --- |
| `Fleet.motoMangos.waiting` (was) | Sent to Moto Mangos. It is waiting for review and goes live once approved; you can keep using the model meanwhile. | ส่งให้ Moto Mangos แล้ว กำลังรอตรวจ และจะขึ้นแสดงเมื่ออนุมัติ ระหว่างนี้ใช้งานรุ่นนี้ต่อได้ |
| `Fleet.motoMangos.waiting` (now) | Sent to Moto Mangos. It is waiting for review. Once it is approved, you switch its listing on here yourself; you can keep using the model meanwhile. | ส่งให้ Moto Mangos แล้ว กำลังรอตรวจ เมื่อได้รับอนุมัติแล้ว คุณเปิดการลงประกาศเองได้ที่นี่ ระหว่างนี้ใช้งานรุ่นนี้ต่อได้ |
| `FormErrors.one_unit_status_change` (new) | Only one vehicle or unit can be sold, retired or marked lost at a time. Please do them one at a time. | ขาย ปลดระวาง หรือแจ้งสูญหายได้ครั้งละหนึ่งคันหรือหนึ่งชิ้นเท่านั้น กรุณาทำทีละรายการ |

The second line is new (24 Nov 2026): the database refuses a change of several vehicles or units to sold, retired or lost in one go (`one_unit_status_change`). The screens change one at a time, so a person should rarely see it. Words chosen: ปลดระวาง, สูญหาย (as the status names), ครั้งละหนึ่งคันหรือหนึ่งชิ้น (one vehicle or one piece of gear at a time). **Provisional; please check.**

## UI polish from the help-docs audit (26 Nov 2026)

New and changed Thai lines on the branch `platform/ui-polish-help-audit`. The English is final. **The Thai is Claude's provisional line; please check.** Words chosen: การอัปเดตครั้งต่อไป (a later update, for every line that used to name a build phase, เฟส), มูลค่าทดแทน (replacement value, as `Pricing.replacement.title`), เลขเครื่องยนต์ (engine number), ลูกค้าหน้าร้าน (walk-ins, now the same in the form and in History).

| Key | English | Thai |
| --- | --- | --- |
| `Common.comingIn` | Coming in a later update | จะมาในการอัปเดตครั้งต่อไป |
| `Orders.noResults` | Orders come in a later update. Your search and filter are kept in the address, so you can bookmark them. | ออเดอร์จะมาในการอัปเดตครั้งต่อไป คำค้นหาและตัวกรองจะอยู่ในที่อยู่หน้าเว็บ จึงบุ๊กมาร์กได้ |
| `Maintenance.dueLater` | Service and renewal alerts come in a later update. | การแจ้งเตือนเซอร์วิสและต่ออายุจะมาในการอัปเดตครั้งต่อไป |
| `Maintenance.searchPlaceholder` | Plate, frame or engine number | ทะเบียน เลขตัวถัง หรือเลขเครื่องยนต์ |
| `Maintenance.searchHelp` | Type a plate, frame or engine number, or press the camera button to scan a vehicle's QR sticker. | พิมพ์ทะเบียน เลขตัวถัง หรือเลขเครื่องยนต์ หรือกดปุ่มกล้องเพื่อสแกนสติกเกอร์ QR ของรถ |
| `Settings.reminders.digestHelp` | One list of everything expiring that month. Not sent yet: the setting is kept, and the digest comes in a later update. | รายการเดียวรวมทุกอย่างที่หมดอายุในเดือนนั้น ยังไม่ได้ส่งในตอนนี้: ระบบเก็บการตั้งค่าไว้ และสรุปจะมาในการอัปเดตครั้งต่อไป |
| `Me.tabBarHelp` | Where your {count, plural, one {tab sits} other {# tabs sit}} on a phone or tablet. On a wide screen they're in the sidebar. | ตำแหน่งของแท็บ {count, plural, other {# แท็บ}}ของคุณบนโทรศัพท์หรือแท็บเล็ต บนจอกว้างแท็บจะอยู่ที่แถบด้านข้าง |
| `Fleet.model.bufferHelp` | Decimals are fine: 0.5 is half an hour. Blank uses the shop default. | ใส่ทศนิยมได้ เช่น 0.5 คือครึ่งชั่วโมง เว้นว่างเพื่อใช้ค่าเริ่มต้นของร้าน |
| `Fleet.unit.platePendingWarning` | This vehicle has no plate yet. | รถคันนี้ยังไม่มีทะเบียน |
| `Fleet.bookings.intro` | The bookings this vehicle is set aside for. Times are {zone} time. Bookings are made and changed from orders, which come in a later update. | การจองที่กันรถคันนี้ไว้ เวลาเป็นเวลา {zone} การสร้างและแก้ไขการจองทำจากออเดอร์ ซึ่งจะมาในการอัปเดตครั้งต่อไป |
| `Fleet.sticker.nothingToPrint` (new) | There are no vehicles in the fleet to print stickers for. Sold and retired vehicles get no sticker. Add a vehicle first. | ไม่มีรถในฟลีตให้พิมพ์สติกเกอร์ รถที่ขายหรือปลดระวางแล้วไม่มีสติกเกอร์ เพิ่มรถก่อน |
| `Products.history.field.ready_now` | Walk-ins | ลูกค้าหน้าร้าน |
| `Locations.marketLater` | Set in a later update. | ตั้งค่าในการอัปเดตครั้งต่อไป |
| `FormErrors.model_has_active_units` | This product still has vehicles in the fleet. Sell or retire them first. | สินค้านี้ยังมีรถอยู่ในฟลีต ขายหรือปลดระวางรถเหล่านั้นก่อน |
| `FormErrors.extrasTryAgain` | Someone else is saving a booking or these extras right now, so nothing was saved. Please try again. | มีคนอื่นกำลังบันทึกการจองหรือของเสริมเหล่านี้อยู่ จึงยังไม่ได้บันทึก โปรดลองอีกครั้ง |
| `FormErrors.replacementZero` (new) | A replacement value can't be 0. Leave it blank if this item has none. | มูลค่าทดแทนเป็น 0 ไม่ได้ ถ้าสินค้านี้ไม่มี ให้เว้นว่างไว้ |
| `FormErrors.seasonDirection` (new) | Choose Increase or Decrease. | เลือกเพิ่มหรือลด |
| `FormErrors.categoryFirst` | Choose a category for this product on the Details tab, save, and then you can send it to Moto Mangos. | เลือกหมวดหมู่ของสินค้านี้ที่แท็บรายละเอียด บันทึก แล้วจึงส่งให้ Moto Mangos ได้ |
| `Settings.coupons.added` | Coupon saved. | บันทึกคูปองแล้ว |
| `Pricing.basis.monthsCapped` (new) | {months} months and {days} days: the extra days held to one more month at {monthly} | {months, plural, other {#}} เดือน และ {days, plural, other {#}} วัน: วันที่เกินคิดไม่เกินอีก 1 เดือน ราคา {monthly} |

## Phase 3, stage 9 prep: order page components, no data (30 Nov 2026)

New Thai lines on the branch `platform/order-page-components`, all under `OrderPage` in `th.json`. The English is final. **The Thai is Claude's provisional line; please check.** Words chosen: ออเดอร์ (order, as elsewhere), รับรถ / คืนรถ (pickup / return), เงินมัดจำ (security deposit), กันวงเงินบัตร (a hold on a card), ปลดวงเงิน (a hold released), ร้านเก็บไว้ (a deposit kept by the shop), เครดิต (credit on an order), ลูกค้าไม่มา (no-show), เวลาผ่อนผัน (grace), หน้าร้าน (the counter channel). `{count, plural, other {...}}` is used where Thai has no plural.

| Key | English | Thai |
| --- | --- | --- |
| `OrderPage.status.held` | Held | กันไว้ชั่วคราว |
| `OrderPage.status.draft` | Draft | ฉบับร่าง |
| `OrderPage.status.requested` | Requested | รอร้านยืนยัน |
| `OrderPage.status.reserved` | Reserved | จองแล้ว |
| `OrderPage.status.picked_up` | Picked up | รับรถแล้ว |
| `OrderPage.status.returned` | Returned | คืนรถแล้ว |
| `OrderPage.status.mixed` | Mixed: {parts} | หลายสถานะ: {parts} |
| `OrderPage.status.mixedOut` | {count} out | ออกไป {count} |
| `OrderPage.status.mixedReserved` | {count} reserved | จองไว้ {count} |
| `OrderPage.status.mixedReturned` | {count} returned | คืนแล้ว {count} |
| `OrderPage.status.archived` | Archived | เก็บเข้าคลังแล้ว |
| `OrderPage.status.canceled` | Canceled | ยกเลิกแล้ว |
| `OrderPage.stage.held` | Held | กันไว้ชั่วคราว |
| `OrderPage.stage.draft` | Draft | ฉบับร่าง |
| `OrderPage.stage.reserved` | Reserved | จองแล้ว |
| `OrderPage.stage.out` | Out | ออกไปแล้ว |
| `OrderPage.stage.returned` | Returned | คืนแล้ว |
| `OrderPage.stage.canceled` | Canceled | ยกเลิกแล้ว |
| `OrderPage.channel.walk_in` | Counter | หน้าร้าน |
| `OrderPage.channel.phone` | Phone | โทรศัพท์ |
| `OrderPage.channel.booking_page` | Booking page | หน้าจองของร้าน |
| `OrderPage.channel.marketplace` | Moto Mangos | Moto Mangos |
| `OrderPage.channel.api` | API | API |
| `OrderPage.header.orders` | Orders | ออเดอร์ |
| `OrderPage.header.title` | Order #{number} | ออเดอร์ #{number} |
| `OrderPage.header.unnumbered` | New order | ออเดอร์ใหม่ |
| `OrderPage.header.code` | Code {code} | รหัส {code} |
| `OrderPage.header.pickup` | Pickup | รับรถ |
| `OrderPage.header.return` | Return | คืนรถ |
| `OrderPage.header.firstPickup` | First pickup | รับรถคันแรก |
| `OrderPage.header.lastReturn` | Last return | คืนรถคันสุดท้าย |
| `OrderPage.header.madeBy` | Made {when} by {name} | สร้างเมื่อ {when} โดย {name} |
| `OrderPage.header.madeOnline` | Booked online {when} | จองออนไลน์เมื่อ {when} |
| `OrderPage.header.returnTo` | Return to {place} | คืนที่ {place} |
| `OrderPage.header.channelHelp` | Where the order came from. It can't be changed. | ช่องทางที่ออเดอร์เข้ามา เปลี่ยนไม่ได้ |
| `OrderPage.header.heldUntil` | Held until {time} | กันไว้ถึง {time} |
| `OrderPage.header.more` | More actions | การทำงานอื่น |
| `OrderPage.main.pick_up` | Pick up | รับรถ |
| `OrderPage.main.pick_upNamed` | Pick up {name} | รับรถ {name} |
| `OrderPage.main.return` | Return | คืนรถ |
| `OrderPage.main.returnNamed` | Return {name} | คืนรถ {name} |
| `OrderPage.main.reserve` | Reserve | จอง |
| `OrderPage.main.confirm` | Confirm | ยืนยัน |
| `OrderPage.main.archive` | Archive | เก็บเข้าคลัง |
| `OrderPage.main.restore` | Restore as draft | กู้คืนเป็นฉบับร่าง |
| `OrderPage.more.take_payment` | Take payment | รับชำระเงิน |
| `OrderPage.more.refund` | Refund credit | คืนเงินเครดิต |
| `OrderPage.more.write_off` | Write off credit | ตัดเครดิตทิ้ง |
| `OrderPage.more.add_products` | Add products | เพิ่มสินค้า |
| `OrderPage.more.unreserve` | Back to draft | กลับเป็นฉบับร่าง |
| `OrderPage.more.revert` | Undo the last step | ย้อนขั้นตอนล่าสุด |
| `OrderPage.more.archive` | Archive | เก็บเข้าคลัง |
| `OrderPage.more.cancel_order` | Cancel order | ยกเลิกออเดอร์ |
| `OrderPage.why.vehicle_out` | A vehicle is out: return it first | มีรถออกไปอยู่: คืนรถก่อน |
| `OrderPage.why.no_credit` | No credit on this order | ออเดอร์นี้ไม่มีเครดิต |
| `OrderPage.why.overdue` | Overdue: return it first | เกินกำหนดคืน: คืนรถก่อน |
| `OrderPage.rentalAction.pick_up` | Pick up | รับรถ |
| `OrderPage.rentalAction.return` | Return | คืนรถ |
| `OrderPage.rentalAction.extend` | Extend rental | ต่อเวลาเช่า |
| `OrderPage.rentalAction.swap` | Swap vehicle | เปลี่ยนรถ |
| `OrderPage.rentalAction.change_dates` | Change dates | เปลี่ยนวันที่ |
| `OrderPage.rentalAction.edit_return_time` | Edit return time | แก้เวลาคืนรถ |
| `OrderPage.rentalAction.return_early` | Return early | คืนรถก่อนกำหนด |
| `OrderPage.rentalAction.cancel_rental` | Cancel rental | ยกเลิกการเช่า |
| `OrderPage.customer.title` | Customer | ลูกค้า |
| `OrderPage.customer.none` | No customer yet. | ยังไม่มีลูกค้า |
| `OrderPage.customer.noneHelp` | A customer is needed to reserve. | ต้องมีลูกค้าจึงจะจองได้ |
| `OrderPage.customer.phone` | Phone | โทรศัพท์ |
| `OrderPage.customer.email` | Email | อีเมล |
| `OrderPage.customer.country` | Country | ประเทศ |
| `OrderPage.customer.earlierOrders` | {count, plural, =0 {First order} one {# earlier order} other {# earlier orders}} | {count, plural, =0 {ออเดอร์แรก} other {เคยสั่ง # ครั้ง}} |
| `OrderPage.customer.depositWaived` | Deposit waived | ยกเว้นเงินมัดจำ |
| `OrderPage.lines.title` | Lines | รายการ |
| `OrderPage.lines.colDates` | Pickup and return | รับและคืนรถ |
| `OrderPage.lines.colVehicle` | Vehicle | รถ |
| `OrderPage.lines.colActions` | Actions | การทำงาน |
| `OrderPage.lines.colTotal` | Total | รวม |
| `OrderPage.lines.days` | {count, plural, one {# day} other {# days}} | {count, plural, other {# วัน}} |
| `OrderPage.lines.out` | out {time} | ออก {time} |
| `OrderPage.lines.back` | back {time} | คืน {time} |
| `OrderPage.lines.noUnit` | No vehicle assigned yet | ยังไม่ได้ระบุรถ |
| `OrderPage.lines.overdue` | Overdue | เกินกำหนดคืน |
| `OrderPage.lines.atRisk` | At risk | มีความเสี่ยง |
| `OrderPage.lines.shortage` | Short | รถไม่พอ |
| `OrderPage.lines.period` | Rental | ค่าเช่า |
| `OrderPage.lines.month` | Month {n} | เดือนที่ {n} |
| `OrderPage.lines.list` | List &lt;strike>{amount}&lt;/strike> | ราคาปกติ &lt;strike>{amount}&lt;/strike> |
| `OrderPage.lines.closed` | Closed {time} | ปิดเมื่อ {time} |
| `OrderPage.lines.marketplaceFee` | Moto Mangos fee, paid online | ค่าธรรมเนียม Moto Mangos ชำระออนไลน์แล้ว |
| `OrderPage.lines.quantity` | × {count} | × {count} |
| `OrderPage.lines.applyToAll` | Apply these dates to all | ใช้วันที่นี้กับทุกคัน |
| `OrderPage.lines.pickupField` | Pickup of {name} | รับรถ {name} |
| `OrderPage.lines.returnField` | Return of {name} | คืนรถ {name} |
| `OrderPage.lines.other` | Other lines | รายการอื่น |
| `OrderPage.chargeName.booking` | Booking | การจอง |
| `OrderPage.chargeName.month` | Month {n} | เดือนที่ {n} |
| `OrderPage.chargeName.swap` | Swap {date} | เปลี่ยนรถ {date} |
| `OrderPage.chargeName.extension` | Extension | ต่อเวลา |
| `OrderPage.chargeName.addition` | Added | เพิ่มเติม |
| `OrderPage.chargeName.early_return` | Early return | คืนก่อนกำหนด |
| `OrderPage.chargeName.late_return` | Late return | คืนช้า |
| `OrderPage.chargeName.difference` | Difference | ส่วนต่าง |
| `OrderPage.chargeName.cancellation_fee` | Cancellation fee | ค่ายกเลิก |
| `OrderPage.chargeStatus.paid` | Paid {date} | ชำระแล้ว {date} |
| `OrderPage.chargeStatus.paidNoDate` | Paid | ชำระแล้ว |
| `OrderPage.chargeStatus.paidFromCredit` | Paid from credit | ชำระจากเครดิต |
| `OrderPage.chargeStatus.dueToday` | Due today | ครบกำหนดวันนี้ |
| `OrderPage.chargeStatus.dueSince` | Due since {date} | ค้างชำระตั้งแต่ {date} |
| `OrderPage.chargeStatus.dueOn` | Due {date} | ครบกำหนด {date} |
| `OrderPage.chargeStatus.left` | {status} ({amount} left) | {status} (เหลือ {amount}) |
| `OrderPage.chargeStatus.credit` | Credit | เครดิต |
| `OrderPage.chargeStatus.nothing` | Nothing to pay | ไม่มียอดต้องชำระ |
| `OrderPage.chargeStatus.void` | Canceled | ยกเลิกแล้ว |
| `OrderPage.totals.title` | Totals | ยอดรวม |
| `OrderPage.totals.subtotal` | Subtotal (list prices) | ยอดรวมย่อย (ราคาปกติ) |
| `OrderPage.totals.priceChanges` | Price changes | การปรับราคา |
| `OrderPage.totals.coupon` | Coupon | คูปอง |
| `OrderPage.totals.credits` | ~~Credits from swaps and returns~~ | ~~เครดิตจากการเปลี่ยนรถและคืนรถ~~ (replaced 14 Dec 2026, issue 137: see below) |
| `OrderPage.totals.total` | Total | รวมทั้งสิ้น |
| `OrderPage.totals.net` | Net | ยอดก่อนภาษี |
| `OrderPage.totals.vatIncluded` | VAT {rate} (included) | VAT {rate} (รวมในราคาแล้ว) |
| `OrderPage.totals.vatAdded` | VAT {rate} | VAT {rate} |
| `OrderPage.totals.deposit` | Security deposit, not in the total or what is due | เงินมัดจำ ไม่รวมในยอดรวมหรือยอดที่ต้องชำระ |
| `OrderPage.payments.title` | Payments | การชำระเงิน |
| `OrderPage.payments.dueNow` | Due now | ต้องชำระตอนนี้ |
| `OrderPage.payments.dueLater` | Due later | ชำระภายหลัง |
| `OrderPage.payments.credit` | Credit | เครดิต |
| `OrderPage.payments.paid` | Paid | ชำระแล้ว |
| `OrderPage.payments.take` | Take payment | รับชำระเงิน |
| `OrderPage.payments.refund` | Refund | คืนเงิน |
| `OrderPage.payments.none` | No payments yet. | ยังไม่มีการชำระเงิน |
| `OrderPage.payments.vat` | VAT {amount} | VAT {amount} |
| `OrderPage.payments.kind.payment` | Payment | ชำระเงิน |
| `OrderPage.payments.kind.refund` | Refund | คืนเงิน |
| `OrderPage.payments.kind.withholding` | Withholding tax | ภาษีหัก ณ ที่จ่าย |
| `OrderPage.payments.kind.reversal` | Reversal | กลับรายการ |
| `OrderPage.payments.kind.chargeback` | Chargeback | การปฏิเสธการชำระ (chargeback) |
| `OrderPage.payments.kind.credit_write_off` | Credit written off | ตัดเครดิตทิ้ง |
| `OrderPage.payments.method.cash` | Cash | เงินสด |
| `OrderPage.payments.method.transfer` | Transfer | โอนเงิน |
| `OrderPage.payments.method.card` | Card (online) | บัตร (ออนไลน์) |
| `OrderPage.payments.method.promptpay` | PromptPay | พร้อมเพย์ |
| `OrderPage.payments.method.deposit` | From the deposit | หักจากเงินมัดจำ |
| `OrderPage.payments.method.other` | Other | อื่น ๆ |
| `OrderPage.charges.title` | Charges | รายการเรียกเก็บ |
| `OrderPage.deposit.title` | Security deposit | เงินมัดจำ |
| `OrderPage.deposit.none` | No deposit on this order. | ออเดอร์นี้ไม่มีเงินมัดจำ |
| `OrderPage.deposit.status.notNeeded` | Not needed | ไม่ต้องวางมัดจำ |
| `OrderPage.deposit.status.requiredAtPickup` | Required at pickup, not yet taken | ต้องวางตอนรับรถ ยังไม่ได้รับ |
| `OrderPage.deposit.status.notTaken` | Not taken at pickup | ไม่ได้รับตอนรับรถ |
| `OrderPage.deposit.status.held` | Held on card {date} | กันวงเงินบัตร {date} |
| `OrderPage.deposit.status.released` | Released {date} | ปลดวงเงินแล้ว {date} |
| `OrderPage.deposit.status.expired` | Hold expired {date} | การกันวงเงินหมดอายุ {date} |
| `OrderPage.deposit.status.charged` | Charged {date} | รับเงินแล้ว {date} |
| `OrderPage.deposit.status.refunded` | Refunded {date} | คืนเงินแล้ว {date} |
| `OrderPage.deposit.status.kept` | Kept {date} | ร้านเก็บไว้ {date} |
| `OrderPage.deposit.status.keptPart` | Kept {kept}, refunded {refunded} | ร้านเก็บไว้ {kept} คืนเงิน {refunded} |
| `OrderPage.deposit.event.held` | Held {date} | กันวงเงิน {date} |
| `OrderPage.deposit.event.released` | Released {date} | ปลดวงเงิน {date} |
| `OrderPage.deposit.event.expired` | Expired {date} | หมดอายุ {date} |
| `OrderPage.deposit.event.charged` | Charged {date} | รับเงิน {date} |
| `OrderPage.deposit.event.refunded` | Refunded {date} | คืนเงิน {date} |
| `OrderPage.deposit.event.kept` | Kept {date} | ร้านเก็บไว้ {date} |
| `OrderPage.deposit.withAmount` | {event} · {amount} | {event} · {amount} |
| `OrderPage.deposit.hold` | Card hold | กันวงเงินบัตร |
| `OrderPage.deposit.charge` | Taken as money | เก็บเป็นเงิน |
| `OrderPage.deposit.takenOnce` | Taken once for this rental. Later months and extensions don't ask for it again. | เก็บครั้งเดียวสำหรับการเช่านี้ เดือนถัดไปและการต่อเวลาจะไม่เก็บซ้ำ |
| `OrderPage.deposit.topUp` | The new vehicle's deposit is {amount} higher. Staff take the difference; it is never charged on its own. | เงินมัดจำของรถคันใหม่สูงกว่าเดิม {amount} พนักงานเก็บส่วนต่างเอง ระบบไม่เรียกเก็บอัตโนมัติ |
| `OrderPage.deposit.take` | Take deposit | รับเงินมัดจำ |
| `OrderPage.deposit.takeTopUp` | Take top-up {amount} | รับส่วนต่าง {amount} |
| `OrderPage.deposit.apart` | Never part of the total or what is due. | ไม่นับรวมในยอดรวมหรือยอดที่ต้องชำระ |
| `OrderPage.cancel.titleOrder` | Cancel order #{number} | ยกเลิกออเดอร์ #{number} |
| `OrderPage.cancel.titleRental` | Cancel {name} | ยกเลิก {name} |
| `OrderPage.cancel.introOrder` | Every rental on the order is canceled and its vehicles are released. | การเช่าทุกรายการในออเดอร์จะถูกยกเลิก และรถจะว่างให้จองได้ |
| `OrderPage.cancel.introRental` | Only this rental is canceled; the rest of the order stays. | ยกเลิกเฉพาะการเช่านี้ ส่วนอื่นของออเดอร์ยังอยู่ |
| `OrderPage.cancel.reason` | Reason | เหตุผล |
| `OrderPage.cancel.by` | Cancelled by | ผู้ยกเลิก |
| `OrderPage.cancel.reasons.customer_request` | Customer request | ลูกค้าขอยกเลิก |
| `OrderPage.cancel.reasons.shop_request` | Shop request | ร้านขอยกเลิก |
| `OrderPage.cancel.reasons.no_show` | No-show | ลูกค้าไม่มา |
| `OrderPage.cancel.reasons.other` | Other | อื่น ๆ |
| `OrderPage.cancel.noShowAnyTime` | The customer isn't coming or didn't come. Can be marked at any time, also before the pickup time. | ลูกค้าจะไม่มาหรือไม่ได้มา เลือกได้ทุกเวลา รวมถึงก่อนเวลารับรถ |
| `OrderPage.cancel.noShowFrom` | On a Moto Mangos order a no-show can be marked from {time}: the pickup time plus {minutes} minutes' grace. | ออเดอร์จาก Moto Mangos เลือก “ลูกค้าไม่มา” ได้ตั้งแต่ {time}: เวลารับรถบวกเวลาผ่อนผัน {minutes} นาที |
| `OrderPage.cancel.noShowNow` | The pickup time and its grace have passed. | เลยเวลารับรถและเวลาผ่อนผันแล้ว |
| `OrderPage.cancel.note` | What happened | เกิดอะไรขึ้น |
| `OrderPage.cancel.byChoice.customer` | Customer | ลูกค้า |
| `OrderPage.cancel.byChoice.shop` | Shop | ร้าน |
| `OrderPage.cancel.credit` | {amount} will then be paid too much. Refund it from Payments. | จะมียอดชำระเกิน {amount} คืนเงินได้ที่การชำระเงิน |
| `OrderPage.cancel.holdOpen` | The hold on the card is still open after this. It has to be released. | การกันวงเงินบัตรจะยังคงอยู่หลังจากนี้ และต้องปลดวงเงินเอง |
| `OrderPage.cancel.confirmOrder` | Cancel order | ยกเลิกออเดอร์ |
| `OrderPage.cancel.confirmRental` | Cancel rental | ยกเลิกการเช่า |
| `OrderPage.cancel.back` | Back | กลับ |
| `OrderPage.canceled.banner` | Canceled {time} by {who}: {reason}. | ยกเลิกเมื่อ {time} โดย{who}: {reason} |
| `OrderPage.canceled.who.customer` | the customer | ลูกค้า |
| `OrderPage.canceled.who.shop` | the shop | ร้าน |
| `OrderPage.canceled.who.system` | the system | ระบบ |
| `OrderPage.canceled.reason.expired` | the hold ran out | หมดเวลากันรถ |
| `OrderPage.canceled.reason.customer_request` | customer request | ลูกค้าขอยกเลิก |
| `OrderPage.canceled.reason.shop_request` | shop request | ร้านขอยกเลิก |
| `OrderPage.canceled.reason.no_show` | no-show | ลูกค้าไม่มา |
| `OrderPage.canceled.reason.other` | other | อื่น ๆ |
| `OrderPage.canceled.recordedBy` | Recorded by {name}. | บันทึกโดย {name} |
| `OrderPage.canceled.credit` | {amount} paid stays on the order as credit. | ยอด {amount} ที่ชำระแล้วเป็นเครดิตในออเดอร์ |
| `OrderPage.otherOrders.trigger` | Other bookings | การจองอื่น |
| `OrderPage.otherOrders.title` | Other bookings of {name} | การจองอื่นของ {name} |
| `OrderPage.otherOrders.none` | No other bookings over these dates. | ไม่มีการจองอื่นในช่วงวันที่นี้ |
| `OrderPage.otherOrders.loading` | Loading… | กำลังโหลด… |
| `OrderPage.otherOrders.number` | #{number} | #{number} |
| `OrderPage.otherOrders.unnumbered` | New order | ออเดอร์ใหม่ |
| `OrderPage.otherOrders.noCustomer` | No customer | ไม่มีลูกค้า |
| `OrderPage.picker.date` | Date | วันที่ |
| `OrderPage.picker.time` | Time | เวลา |
| `OrderPage.notes.title` | Notes | บันทึก |
| `Maintenance.showingFirst` | Showing the first {count}. Refine your search. | แสดง {count} รายการแรก โปรดค้นหาให้เจาะจงขึ้น |
| `Dashboard.overdueServicesLater` | Overdue services come in a later update. | เซอร์วิสที่เกินกำหนดจะมาในการอัปเดตครั้งต่อไป |
| `Dashboard.renewalsRange` | Renewals listed up to {to}, your first reminder day. | แสดงการต่ออายุถึงวันที่ {to} ซึ่งเป็นวันเตือนแรกของร้าน |
| `FormErrors.unit_is_out` | This vehicle is out on a rental. Return it first, or mark it lost if it's missing. | รถคันนี้กำลังถูกเช่าอยู่ ต้องรับคืนก่อน หรือทำเครื่องหมายว่าสูญหายหากรถหายไป |

## Phase 3, stage 8: emails and late rentals on the Dashboard (1 Dec 2026; updated 2 Dec 2026)

New Thai lines on the branch `phase-3-stage-8`: the email texts (`Emails.*` in `th.json`, sent only once Phase 6 switches sending on) and the Dashboard's late item (`Dashboard.overdue`). The English is final. **The Thai is Claude's provisional line; please check.** Words chosen as on the order page: ออเดอร์ (order), เวลาผ่อนผัน (grace), เกินกำหนดคืน (overdue); the renewal kinds are Fleet's (`Fleet.renewals.kind.*`, already reviewed). `{days, plural, other {...}}` where Thai has no plural.

**Updated 2 Dec 2026 (Mark: one email per order, listing its rentals).** `Emails.endOfRental.ended`, `overdueCustomer.late`, `overdueStaff.subject` and `overdueStaff.late` now take `{items}`, the order's rentals joined by the reader's language (in Thai: "A B และC", as ICU joins them). Please check those four as whole sentences with two or three vehicles in them.

**Updated again 2 Dec 2026 (re-check of PR 105).** `Emails.endOfRental.returnIt` and `Emails.overdueCustomer.returnIt` now say "bring them back" when a message lists several: in Thai, one item is กรุณานำมาคืน and several are กรุณานำทั้ง # รายการมาคืน (all # items). Please check both forms, and whether รายการ (items) is the right word when they are vehicles.

**Also changed on this branch:** `FormErrors.unitInUse` (an existing line): คำสั่งเช่า became ออเดอร์, to match the order page's word. Please confirm.

**Questions for Korn:**

1. `Emails.greeting` is สวัสดี with no polite particle (ครับ or ค่ะ), because the email does not know who is writing or reading. Does a bare สวัสดี read well enough to a customer in an email from a shop, or should it be something else (for example สวัสดีค่ะ/ครับ chosen per shop, or เรียน คุณลูกค้า)?

| Key | English | Thai |
| --- | --- | --- |
| `Emails.item` | {product} ({plate}) | {product} ({plate}) |
| `Emails.order` | Order #{number} | ออเดอร์ #{number} |
| `Emails.greeting` | Hello, | สวัสดี |
| `Emails.footer` | Sent on behalf of {shop}. | ส่งในนามของ {shop} |
| `Emails.endOfRental.subject` | Your rental from {shop} has ended | การเช่ากับ {shop} ของคุณสิ้นสุดแล้ว |
| `Emails.endOfRental.ended` | Your rental of {items} ended at {endsAt}. | การเช่า {items} ของคุณสิ้นสุดเมื่อ {endsAt} |
| `Emails.endOfRental.returnIt` | {count, plural, one {Please bring it back to {shop}. To keep it longer,} other {Please bring them back to {shop}. To keep them longer,}} reply to this email or contact the shop to extend your rental. | {count, plural, =1 {กรุณานำมาคืนที่ {shop}} other {กรุณานำทั้ง # รายการมาคืนที่ {shop}}} หากต้องการเช่าต่อ ตอบกลับอีเมลนี้หรือติดต่อร้านเพื่อขยายเวลาเช่า |
| `Emails.overdueCustomer.subject` | Your rental from {shop} is overdue | การเช่ากับ {shop} ของคุณเกินกำหนดคืนแล้ว |
| `Emails.overdueCustomer.late` | Your rental of {items} was due back at {endsAt} and is now {days, plural, one {# day} other {# days}} late. | {items} ที่คุณเช่าครบกำหนดคืนเมื่อ {endsAt} และตอนนี้เกินกำหนดมา {days, plural, other {# วัน}} |
| `Emails.overdueCustomer.returnIt` | {count, plural, one {Please bring it back} other {Please bring them back}} to {shop} as soon as you can, or contact the shop to extend. A late return may be charged. | {count, plural, =1 {กรุณานำมาคืน} other {กรุณานำทั้ง # รายการมาคืน}}ที่ {shop} โดยเร็วที่สุด หรือติดต่อร้านเพื่อขยายเวลาเช่า การคืนล่าช้าอาจมีค่าใช้จ่าย |
| `Emails.overdueStaff.subject` | Overdue: order #{number}, {days, plural, one {# day} other {# days}} late | เกินกำหนดคืน: ออเดอร์ #{number} เกินมา {days, plural, other {# วัน}} |
| `Emails.overdueStaff.late` | Still out on order #{number}, due back at {endsAt}: {items}. | ยังไม่ได้คืนในออเดอร์ #{number} ครบกำหนดคืนเมื่อ {endsAt}: {items} |
| `Emails.overdueStaff.since` | Late since {overdueAt} (the end plus your grace time): {days, plural, one {# day} other {# days}}. | เกินกำหนดตั้งแต่ {overdueAt} (เวลาสิ้นสุดบวกเวลาผ่อนผันของร้าน): {days, plural, other {# วัน}} |
| `Emails.overdueStaff.action` | Open the order to call or message the customer. | เปิดออเดอร์เพื่อโทรหรือส่งข้อความถึงลูกค้า |
| `Emails.renewalReminder.subject` | {plate}: {kind} expires on {date} | {plate}: {kind} หมดอายุวันที่ {date} |
| `Emails.renewalReminder.body` | The {kind} of {plate} expires on {date}. Record the renewal in Fleet once it is done. | {kind} ของ {plate} หมดอายุวันที่ {date} บันทึกการต่ออายุในหน้ารถทั้งหมดเมื่อดำเนินการแล้ว |
| `Emails.renewalExpired.subject` | {plate}: {kind} expired on {date} | {plate}: {kind} หมดอายุแล้วเมื่อวันที่ {date} |
| `Emails.renewalExpired.body` | The {kind} of {plate} expired on {date}. Renew it before the vehicle goes out again. | {kind} ของ {plate} หมดอายุแล้วเมื่อวันที่ {date} กรุณาต่ออายุก่อนนำรถออกให้เช่าอีกครั้ง |
| `Emails.renewalDigest.subject` | Tax and insurance due in {month} | ภาษีและประกันที่ครบกำหนดใน {month} |
| `Emails.renewalDigest.intro` | These records expire in {month}: | รายการเหล่านี้หมดอายุใน {month}: |
| `Emails.renewalDigest.line` | {plate}: {kind}, {date} | {plate}: {kind}, {date} |
| `Emails.noPlate` | no plate | ไม่มีทะเบียน |
| `Dashboard.overdue` | {item} · order #{number} · {days, plural, =0 {late today} one {# day late} other {# days late}} | {item} · ออเดอร์ #{number} · {days, plural, =0 {เกินกำหนดวันนี้} other {เกินกำหนด # วัน}} |
| `FormErrors.unitInUse` | This vehicle is on bookings, so it can't be deleted: past orders need it. You can retire it instead: it leaves the fleet list and can't be rented, and its history is kept. | รถคันนี้อยู่ในการจอง จึงลบไม่ได้ เพราะออเดอร์ที่ผ่านมายังต้องใช้ข้อมูลรถ คุณปลดระวางแทนได้: รถจะออกจากรายการรถและเช่าไม่ได้ แต่ประวัติยังอยู่ |

## Phase 3 stage 9: order page changes (OrderChanges) (2 Dec 2026)

The order page's priced changes: Return with the late charge, Extend, Swap, Return early, Edit return time, Change dates, Add products and the coupon (`components/order/change-dialogs.tsx`). Claude's translations, for Korn's check.

| Key | English | Thai |
| --- | --- | --- |
| `OrderChanges.rentalDates` | {from} → {to} | {from} → {to} |
| `OrderChanges.back` | Back | ย้อนกลับ |
| `OrderChanges.working` | Saving… | กำลังบันทึก… |
| `OrderChanges.pricing` | Working out the price… | กำลังคำนวณราคา… |
| `OrderChanges.leftover.credit` | Keep it as credit on the order | เก็บไว้เป็นเครดิตในคำสั่งซื้อ |
| `OrderChanges.leftover.refund` | Refund it to the customer | คืนเงินให้ลูกค้า |
| `OrderChanges.leftover.no_charge` | No charge: the shop keeps it | ไม่คิดค่าใช้จ่าย: ร้านเก็บไว้ |
| `OrderChanges.return.title` | Return {name} | คืนรถ {name} |
| `OrderChanges.return.at` | Returned at | เวลาคืนรถ |
| `OrderChanges.return.onTime` | On time: late only after {time}. | คืนตรงเวลา: ถือว่าล่าช้าหลัง {time} |
| `OrderChanges.return.late` | Late: the grace ran out at {time}. | คืนล่าช้า: เลยเวลาผ่อนผันเมื่อ {time} |
| `OrderChanges.return.lateCharge` | Late charge | ค่าปรับคืนช้า |
| `OrderChanges.return.waive` | Waive the late charge | ยกเว้นค่าปรับคืนช้า |
| `OrderChanges.return.waiveReason` | Why it is waived | เหตุผลที่ยกเว้น |
| `OrderChanges.return.confirm` | Return | คืนรถ |
| `OrderChanges.extend.title` | Extend {name} | ขยายเวลาเช่า {name} |
| `OrderChanges.extend.newEnd` | New return | เวลาคืนใหม่ |
| `OrderChanges.extend.notLater` | The new return must be after the current one. | เวลาคืนใหม่ต้องอยู่หลังเวลาคืนเดิม |
| `OrderChanges.extend.period` | {from} → {to} | {from} → {to} |
| `OrderChanges.extend.total` | Extension | ค่าขยายเวลา |
| `OrderChanges.extend.due` | Due when the added time starts. No coupon and no new deposit. | ถึงกำหนดชำระเมื่อช่วงเวลาที่เพิ่มเริ่มต้น ไม่ใช้คูปองและไม่เก็บมัดจำเพิ่ม |
| `OrderChanges.extend.confirm` | Extend | ขยายเวลา |
| `OrderChanges.swap.title` | Swap {name} | เปลี่ยนรถ {name} |
| `OrderChanges.swap.to` | Swap to | เปลี่ยนเป็น |
| `OrderChanges.swap.noUnits` | No other vehicle is free at this location until the return. | ไม่มีรถคันอื่นว่างที่สาขานี้จนถึงเวลาคืน |
| `OrderChanges.swap.option` | How the new vehicle is charged | วิธีคิดค่ารถคันใหม่ |
| `OrderChanges.swap.options.remainder` | Remainder of the period | ส่วนที่เหลือของรอบเช่า |
| `OrderChanges.swap.options.prorated` | Prorated difference | ส่วนต่างตามสัดส่วน |
| `OrderChanges.swap.options.no_charge` | No extra charge | ไม่คิดเพิ่ม |
| `OrderChanges.swap.options.manual` | Manual amount | ระบุจำนวนเอง |
| `OrderChanges.swap.manualAmount` | Extra the customer pays | จำนวนที่ลูกค้าจ่ายเพิ่ม |
| `OrderChanges.swap.manualReason` | Why | เหตุผล |
| `OrderChanges.swap.leftover` | If the new vehicle costs less | หากรถคันใหม่ราคาถูกกว่า |
| `OrderChanges.swap.repair` | Put the old vehicle into repair (breakdown) | ส่งรถคันเดิมเข้าซ่อม (รถเสีย) |
| `OrderChanges.swap.newPeriod` | New vehicle, rest of the period | รถคันใหม่ ส่วนที่เหลือของรอบเช่า |
| `OrderChanges.swap.unused` | Unused part of the old vehicle | ส่วนที่ไม่ได้ใช้ของรถคันเดิม |
| `OrderChanges.swap.total` | Swap charge | ค่าเปลี่ยนรถ |
| `OrderChanges.swap.laterMonths` | {count, plural, one {The later month is} other {The # later months are}} priced again for the new vehicle. | {count, plural, other {คำนวณราคาเดือนถัดไป # เดือนใหม่สำหรับรถคันใหม่}} |
| `OrderChanges.swap.depositHigher` | The new vehicle's deposit is {amount} higher. Take the top-up from the deposit card; it is never charged here. | มัดจำของรถคันใหม่สูงกว่า {amount} โปรดเก็บส่วนเพิ่มที่การ์ดมัดจำ ระบบจะไม่เรียกเก็บที่นี่ |
| `OrderChanges.swap.depositLower` | The new vehicle's deposit is {amount} lower. Nothing is moved. | มัดจำของรถคันใหม่ต่ำกว่า {amount} ไม่มีการโอนเงินใด ๆ |
| `OrderChanges.swap.confirm` | Swap | เปลี่ยนรถ |
| `OrderChanges.early.title` | Return {name} early | คืนรถ {name} ก่อนกำหนด |
| `OrderChanges.early.at` | Returned at | เวลาคืนรถ |
| `OrderChanges.early.leftover` | The unused part | ส่วนที่ไม่ได้ใช้ |
| `OrderChanges.early.unused` | Unused part credited | ส่วนที่ไม่ได้ใช้ที่คืนเป็นเครดิต |
| `OrderChanges.early.then.credit` | It stays on the order as credit and pays what is due first. | เก็บเป็นเครดิตในคำสั่งซื้อและใช้ชำระยอดค้างก่อน |
| `OrderChanges.early.then.refund` | It is refunded: record the refund in Payments. | คืนเงิน: โปรดบันทึกการคืนเงินในส่วนการชำระเงิน |
| `OrderChanges.early.then.no_charge` | The shop keeps it: nothing is credited. | ร้านเก็บไว้: ไม่มีการคืนเครดิต |
| `OrderChanges.early.confirm` | Return early | คืนก่อนกำหนด |
| `OrderChanges.editReturn.title` | Edit the return time of {name} | แก้ไขเวลาคืนรถ {name} |
| `OrderChanges.editReturn.at` | Returned at | เวลาคืนรถ |
| `OrderChanges.editReturn.reason` | Why it is changed | เหตุผลที่แก้ไข |
| `OrderChanges.editReturn.difference` | Difference to what was charged | ส่วนต่างจากที่เรียกเก็บแล้ว |
| `OrderChanges.editReturn.notAllowed` | The shop's staff permissions don't allow editing a return time. | สิทธิ์พนักงานของร้านไม่อนุญาตให้แก้ไขเวลาคืนรถ |
| `OrderChanges.editReturn.confirm` | Save the return time | บันทึกเวลาคืนรถ |
| `OrderChanges.dates.title` | Change dates | เปลี่ยนวันที่ |
| `OrderChanges.dates.pickup` | Pickup | รับรถ |
| `OrderChanges.dates.return` | Return | คืนรถ |
| `OrderChanges.dates.applyToAll` | Apply these dates to all | ใช้วันที่นี้กับทุกรายการ |
| `OrderChanges.dates.endAfterStart` | The return must be after the pickup. | เวลาคืนต้องอยู่หลังเวลารับ |
| `OrderChanges.dates.was` | Before | เดิม |
| `OrderChanges.dates.now` | New total | ยอดรวมใหม่ |
| `OrderChanges.dates.confirm` | Save dates | บันทึกวันที่ |
| `OrderChanges.add.title` | Add products | เพิ่มสินค้า |
| `OrderChanges.add.search` | Search to add products | ค้นหาเพื่อเพิ่มสินค้า |
| `OrderChanges.add.searchPlaceholder` | Name | ชื่อ |
| `OrderChanges.add.results` | Products | สินค้า |
| `OrderChanges.add.chosen` | To add | รายการที่จะเพิ่ม |
| `OrderChanges.add.free` | {count} free | ว่าง {count} |
| `OrderChanges.add.service` | Service | บริการ |
| `OrderChanges.add.quantity` | How many {name} | จำนวน {name} |
| `OrderChanges.add.remove` | Remove | ลบ |
| `OrderChanges.add.total` | Added | ยอดที่เพิ่ม |
| `OrderChanges.add.deposit` | Security deposit, not in the total | เงินมัดจำ ไม่รวมในยอด |
| `OrderChanges.add.confirm` | Add to order | เพิ่มในคำสั่งซื้อ |
| `OrderChanges.coupon.title` | Coupon | คูปอง |
| `OrderChanges.coupon.help` | Leave the code empty to take the coupon off. | เว้นรหัสว่างไว้เพื่อนำคูปองออก |
| `OrderChanges.coupon.code` | Coupon code | รหัสคูปอง |
| `OrderChanges.coupon.check` | Check | ตรวจสอบ |
| `OrderChanges.coupon.notApplied` | The coupon would take nothing off this order. | คูปองนี้ไม่ลดราคาคำสั่งซื้อนี้ |
| `OrderChanges.coupon.confirm` | Use this coupon | ใช้คูปองนี้ |
| `OrderChanges.coupon.remove` | Take the coupon off | นำคูปองออก |

## Phase 3 stage 9: New order and the order page (2 Dec 2026)

New order (`NewOrderForm`), the order page's own dialogs, History and the database's refusals in words (`OrderActions`), and the menu entries and labels added to `OrderPage` and `Nav` (New order took `/new-order`; the Price check moved to `/price-check`). The priced changes are in the section before this one.

| Key | English | Thai |
| --- | --- | --- |
| `NewOrderForm.title` | New order | สร้างคำสั่งซื้อ |
| `NewOrderForm.notSaved` | Not saved | ยังไม่บันทึก |
| `NewOrderForm.location` | Pickup and return place | สถานที่รับและคืนรถ |
| `NewOrderForm.priceCheck` | Price check | เช็กราคา |
| `NewOrderForm.noLines` | Search above to add vehicles, gear or services. | ค้นหาด้านบนเพื่อเพิ่มรถ อุปกรณ์ หรือบริการ |
| `NewOrderForm.unit` | Vehicle | รถ |
| `NewOrderForm.anyUnit` | Any free vehicle | รถคันใดก็ได้ที่ว่าง |
| `NewOrderForm.quantity` | Quantity | จำนวน |
| `NewOrderForm.with` | With | ใช้กับ |
| `NewOrderForm.alone` | On its own | แยกเดี่ยว |
| `NewOrderForm.remove` | Remove {name} | ลบ {name} |
| `NewOrderForm.schedule` | What is due when | กำหนดชำระ |
| `NewOrderForm.atBooking` | At booking | เมื่อจอง |
| `NewOrderForm.dueOn` | due {date} | ครบกำหนด {date} |
| `NewOrderForm.couponTitle` | Coupon | คูปอง |
| `NewOrderForm.coupon` | Coupon code | รหัสคูปอง |
| `NewOrderForm.couponApplied` | Coupon applied: {amount} off. | ใช้คูปองแล้ว: ลด {amount} |
| `NewOrderForm.couponNotApplied` | The coupon isn't applied (another discount is better, or it takes nothing). | ไม่ได้ใช้คูปอง (มีส่วนลดอื่นที่ดีกว่า หรือคูปองไม่ลดราคา) |
| `NewOrderForm.notesHelp` | Seen by staff only | พนักงานเท่านั้นที่เห็น |
| `NewOrderForm.reserve` | Reserve | จอง |
| `NewOrderForm.hold` | Hold for {minutes} minutes | กันรถไว้ {minutes} นาที |
| `NewOrderForm.draft` | Save as draft | บันทึกเป็นแบบร่าง |
| `NewOrderForm.searchProducts` | Search to add products | ค้นหาเพื่อเพิ่มสินค้า |
| `NewOrderForm.free` | {count} free | ว่าง {count} |
| `NewOrderForm.noCount` | Service | บริการ |
| `NewOrderForm.customer.search` | Find a customer | ค้นหาลูกค้า |
| `NewOrderForm.customer.searchHelp` | Name, phone or email | ชื่อ เบอร์โทร หรืออีเมล |
| `NewOrderForm.customer.add` | Add a new customer | เพิ่มลูกค้าใหม่ |
| `NewOrderForm.customer.change` | Change | เปลี่ยน |
| `NewOrderForm.customer.name` | Name | ชื่อ |
| `NewOrderForm.customer.phone` | Phone | เบอร์โทร |
| `NewOrderForm.customer.email` | Email | อีเมล |
| `NewOrderForm.customer.save` | Save customer | บันทึกลูกค้า |
| `NewOrderForm.customer.cancel` | Cancel | ยกเลิก |
| `NewOrderForm.customer.invalid` | Check the phone and email. | โปรดตรวจสอบเบอร์โทรและอีเมล |
| `NewOrderForm.customer.failed` | The customer couldn't be saved. Try again. | บันทึกลูกค้าไม่สำเร็จ โปรดลองอีกครั้ง |
| `NewOrderForm.results` | Products to add | สินค้าที่เพิ่มได้ |
| `OrderActions.refusal.overlap` | This vehicle is booked from {from} to {to} (order #{number}). | รถคันนี้ถูกจองแล้วตั้งแต่ {from} ถึง {to} (คำสั่งซื้อ #{number}) |
| `OrderActions.refusal.overlapHeld` | This vehicle is held from {from} to {to} by an order not finished yet. | รถคันนี้ถูกกันไว้ตั้งแต่ {from} ถึง {to} โดยคำสั่งซื้อที่ยังไม่เสร็จ |
| `OrderActions.refusal.unknown` | The database refused this ({reason}). Nothing was changed. | ฐานข้อมูลปฏิเสธรายการนี้ ({reason}) ไม่มีการเปลี่ยนแปลงใด ๆ |
| `OrderActions.refusal.not_allowed` | Your role or the shop's staff permissions don't allow this. | บทบาทของคุณหรือสิทธิ์พนักงานของร้านไม่อนุญาตให้ทำรายการนี้ |
| `OrderActions.refusal.not_found` | This order, or something on it, no longer exists. | ไม่พบคำสั่งซื้อนี้ หรือรายการในคำสั่งซื้อแล้ว |
| `OrderActions.refusal.try_again` | Someone else was changing this order. Nothing was saved: try again. | มีคนอื่นกำลังแก้ไขคำสั่งซื้อนี้อยู่ ยังไม่มีการบันทึก โปรดลองอีกครั้ง |
| `OrderActions.refusal.not_booked` | The order isn't booked any more (its hold may have run out). | คำสั่งซื้อนี้ไม่ได้อยู่ในสถานะจองแล้ว (การกันรถอาจหมดเวลา) |
| `OrderActions.refusal.hold_expired` | The hold ran out. The order is a draft now: hold or reserve it again. | การกันรถหมดเวลาแล้ว คำสั่งซื้อกลับเป็นแบบร่าง โปรดกันรถหรือจองอีกครั้ง |
| `OrderActions.refusal.stale` | The order changed since you opened it. Reload and try again. | คำสั่งซื้อมีการเปลี่ยนแปลงหลังจากที่คุณเปิด โปรดโหลดใหม่แล้วลองอีกครั้ง |
| `OrderActions.refusal.bookings_changed` | The bookings changed meanwhile. Reload and try again. | การจองมีการเปลี่ยนแปลงระหว่างนั้น โปรดโหลดใหม่แล้วลองอีกครั้ง |
| `OrderActions.refusal.unit_taken` | That vehicle is already booked for these dates. | รถคันนั้นถูกจองแล้วในช่วงวันที่นี้ |
| `OrderActions.refusal.unit_twice` | The same vehicle can't be on this order twice at the same time. | รถคันเดียวกันอยู่ในคำสั่งซื้อนี้ซ้ำในเวลาเดียวกันไม่ได้ |
| `OrderActions.refusal.unavailable` | Nothing of this product is free for these dates. | สินค้านี้ไม่มีว่างในช่วงวันที่นี้ |
| `OrderActions.refusal.nothing_to_reserve` | There is nothing on this order to reserve. | ไม่มีรายการในคำสั่งซื้อนี้ให้จอง |
| `OrderActions.refusal.not_reservable` | This order can't be reserved as it is. | ไม่สามารถจองคำสั่งซื้อนี้ได้ในสภาพปัจจุบัน |
| `OrderActions.refusal.not_held` | The order isn't held. | คำสั่งซื้อนี้ไม่ได้ถูกกันรถไว้ |
| `OrderActions.refusal.not_draft` | The order isn't a draft. | คำสั่งซื้อนี้ไม่ใช่แบบร่าง |
| `OrderActions.refusal.not_assignable` | A vehicle can't be assigned to this rental now. | ไม่สามารถกำหนดรถให้กับการเช่านี้ได้ในตอนนี้ |
| `OrderActions.refusal.too_many_lines` | Too many lines on one order (200 at most). | จำนวนรายการในคำสั่งซื้อเดียวมากเกินไป (สูงสุด 200) |
| `OrderActions.refusal.customer_needed` | A customer is needed for this. | ต้องระบุลูกค้าสำหรับรายการนี้ |
| `OrderActions.refusal.customer_not_found` | That customer no longer exists. | ไม่พบลูกค้ารายนี้แล้ว |
| `OrderActions.refusal.coupon_not_valid` | The coupon no longer applies to this order. | คูปองนี้ใช้กับคำสั่งซื้อนี้ไม่ได้แล้ว |
| `OrderActions.refusal.coupon_used_up` | The coupon's last use went to another booking. | คูปองนี้ถูกใช้ครั้งสุดท้ายไปกับการจองอื่นแล้ว |
| `OrderActions.refusal.coupon_refused` | The coupon can't be used for this booking. | ไม่สามารถใช้คูปองนี้กับการจองนี้ได้ |
| `OrderActions.refusal.cant_be_priced` | A product on this order has no price yet. Set its price first. | สินค้าในคำสั่งซื้อนี้ยังไม่มีราคา โปรดตั้งราคาก่อน |
| `OrderActions.refusal.not_listed` | This vehicle isn't listed on Moto Mangos. | รถคันนี้ไม่ได้ลงประกาศบน Moto Mangos |
| `OrderActions.refusal.cap_reached` | The Moto Mangos limit for this vehicle is reached. | ถึงขีดจำกัดของ Moto Mangos สำหรับรถคันนี้แล้ว |
| `OrderActions.refusal.blocked` | It can't be picked up yet: a vehicle is missing, not ready, still out, or the order has no customer. | ยังรับรถไม่ได้: ยังไม่มีรถ รถยังไม่พร้อม รถยังไม่ถูกคืน หรือคำสั่งซื้อยังไม่มีลูกค้า |
| `OrderActions.refusal.before_pickup_time` | It's too early to pick this up. Change the dates first. | ยังเร็วเกินไปที่จะรับรถ โปรดเปลี่ยนวันที่ก่อน |
| `OrderActions.refusal.nothing_to_pick_up` | Nothing on this order is waiting to be picked up. | ไม่มีรายการในคำสั่งซื้อนี้ที่รอรับ |
| `OrderActions.refusal.location_needed` | Say which location the items for sale leave from. | โปรดระบุสาขาที่สินค้าขายจะออกจาก |
| `OrderActions.refusal.location_not_found` | That location no longer exists. | ไม่พบสาขานี้แล้ว |
| `OrderActions.refusal.stock_below_zero` | An item for sale has run out of stock. | สินค้าขายหมดสต็อกแล้ว |
| `OrderActions.refusal.not_out` | This rental isn't out. | การเช่านี้ยังไม่ได้รับรถออกไป |
| `OrderActions.refusal.not_returned` | This rental hasn't been returned. | การเช่านี้ยังไม่ได้คืนรถ |
| `OrderActions.refusal.in_the_future` | That time is in the future. | เวลานั้นอยู่ในอนาคต |
| `OrderActions.refusal.before_pickup` | That time is before the pickup. | เวลานั้นอยู่ก่อนเวลารับรถ |
| `OrderActions.refusal.late_charge_needed` | This return is late (after {time}): take the late charge or waive it with a reason. | การคืนรถนี้ล่าช้า (หลัง {time}) โปรดคิดค่าปรับคืนช้า หรือยกเว้นพร้อมระบุเหตุผล |
| `OrderActions.refusal.late_charge` | The late charge doesn't match the return. Reload and try again. | ค่าปรับคืนช้าไม่ตรงกับการคืนรถ โปรดโหลดใหม่แล้วลองอีกครั้ง |
| `OrderActions.refusal.not_late` | This return isn't late: there is no late charge to take or waive. | การคืนรถนี้ไม่ล่าช้า ไม่มีค่าปรับให้คิดหรือยกเว้น |
| `OrderActions.refusal.charge_has_money` | Money has been paid on that charge, so this step can't be undone. | มีการชำระเงินในค่าใช้จ่ายนั้นแล้ว จึงย้อนขั้นตอนนี้ไม่ได้ |
| `OrderActions.refusal.open_balance` | Something is still owed on this order. | คำสั่งซื้อนี้ยังมียอดค้างชำระ |
| `OrderActions.refusal.open_chargeback` | The order has an open chargeback. | คำสั่งซื้อนี้มีการโต้แย้งการชำระเงินที่ยังไม่ปิด |
| `OrderActions.refusal.credit` | The order has credit left: refund or write it off first. | คำสั่งซื้อนี้ยังมีเครดิตคงเหลือ โปรดคืนเงินหรือตัดจำหน่ายก่อน |
| `OrderActions.refusal.deposit_held` | A deposit is still held: return or keep it first. | ยังถือเงินมัดจำอยู่ โปรดคืนหรือหักมัดจำก่อน |
| `OrderActions.refusal.not_archived` | The order isn't archived. | คำสั่งซื้อนี้ไม่ได้ถูกเก็บถาวร |
| `OrderActions.refusal.too_early_for_no_show` | A no-show can't be marked yet on this order. | ยังบันทึกว่าลูกค้าไม่มาไม่ได้สำหรับคำสั่งซื้อนี้ |
| `OrderActions.refusal.unit_is_out` | The vehicle is out on a rental. | รถคันนี้ถูกเช่าออกไปอยู่ |
| `OrderActions.refusal.not_editable` | This can only be changed before pickup. For a rental that is out, extend it. | เปลี่ยนได้เฉพาะก่อนรับรถเท่านั้น สำหรับการเช่าที่รับรถแล้ว โปรดใช้การขยายเวลาเช่า |
| `OrderActions.refusal.not_cancellable` | This rental can't be canceled: it is out or returned, or the order is closed. | ยกเลิกการเช่านี้ไม่ได้ เพราะรับรถแล้ว คืนแล้ว หรือคำสั่งซื้อปิดแล้ว |
| `OrderActions.refusal.last_rental` | It's the last rental on the order: cancel the order instead. | นี่คือการเช่ารายการสุดท้ายในคำสั่งซื้อ โปรดยกเลิกคำสั่งซื้อแทน |
| `OrderActions.refusal.not_canceled` | The order isn't canceled. | คำสั่งซื้อนี้ไม่ได้ถูกยกเลิก |
| `OrderActions.refusal.not_restorable` | This order can't be restored. | ไม่สามารถกู้คืนคำสั่งซื้อนี้ได้ |
| `OrderActions.refusal.picked_up` | Something on the order has been picked up already. | มีรายการในคำสั่งซื้อที่รับรถไปแล้ว |
| `OrderActions.refusal.pickup_moved` | The pickup time changed meanwhile. Reload and try again. | เวลารับรถมีการเปลี่ยนแปลงระหว่างนั้น โปรดโหลดใหม่แล้วลองอีกครั้ง |
| `OrderActions.refusal.not_extendable` | This rental can't be extended. | ไม่สามารถขยายเวลาการเช่านี้ได้ |
| `OrderActions.refusal.not_later` | The new end must be after the current end. | เวลาสิ้นสุดใหม่ต้องอยู่หลังเวลาสิ้นสุดปัจจุบัน |
| `OrderActions.refusal.not_early` | The booked end has passed: return it instead. | เลยเวลาสิ้นสุดที่จองไว้แล้ว โปรดใช้การคืนรถแทน |
| `OrderActions.refusal.early_return` | This was an early return: undo it and return it again to change the time. | นี่คือการคืนรถก่อนกำหนด หากต้องการเปลี่ยนเวลา โปรดย้อนกลับแล้วคืนรถใหม่ |
| `OrderActions.refusal.rental_overdue` | The rental is overdue: return it first. | การเช่านี้เกินกำหนดแล้ว โปรดคืนรถก่อน |
| `OrderActions.refusal.same_unit` | That is the vehicle it already has. | นี่คือรถคันเดิมที่ใช้อยู่แล้ว |
| `OrderActions.refusal.wrong_location` | That vehicle is at another location. | รถคันนั้นอยู่ที่สาขาอื่น |
| `OrderActions.refusal.unit_not_found` | That vehicle no longer exists. | ไม่พบรถคันนั้นแล้ว |
| `OrderActions.refusal.unit_not_active` | That vehicle isn't active (in repair, or not in the fleet). | รถคันนั้นไม่พร้อมใช้งาน (อยู่ระหว่างซ่อม หรือไม่อยู่ในกองรถ) |
| `OrderActions.refusal.unit_busy` | That vehicle is being changed by someone else. Try again. | มีคนอื่นกำลังแก้ไขรถคันนั้นอยู่ โปรดลองอีกครั้ง |
| `OrderActions.refusal.unit_not_in_fleet` | That vehicle was sold, retired or marked lost. | รถคันนั้นถูกขาย ปลดระวาง หรือแจ้งหายแล้ว |
| `OrderActions.refusal.unchanged` | Nothing changed. | ไม่มีการเปลี่ยนแปลง |
| `OrderActions.refusal.charges_changed` | The charges changed since they were priced. Reload and try again. | ค่าใช้จ่ายมีการเปลี่ยนแปลงหลังการคำนวณราคา โปรดโหลดใหม่แล้วลองอีกครั้ง |
| `OrderActions.refusal.later_periods_needed` | The later months must be priced again. Reload and try again. | ต้องคำนวณราคาของเดือนถัดไปใหม่ โปรดโหลดใหม่แล้วลองอีกครั้ง |
| `OrderActions.refusal.no_later_periods` | There are no later months to price again. | ไม่มีเดือนถัดไปให้คำนวณราคาใหม่ |
| `OrderActions.refusal.difference_needed` | Money was paid on the old charge: a difference is needed. Reload and try again. | มีการชำระเงินในค่าใช้จ่ายเดิมแล้ว ต้องมีส่วนต่าง โปรดโหลดใหม่แล้วลองอีกครั้ง |
| `OrderActions.refusal.overpayment` | That is more than is open on the order ({open}). Give change in cash. | จำนวนเงินมากกว่ายอดค้างชำระ ({open}) โปรดทอนเงินสด |
| `OrderActions.refusal.order_archived` | The order is archived: unarchive it first. | คำสั่งซื้อนี้ถูกเก็บถาวรแล้ว โปรดยกเลิกการเก็บถาวรก่อน |
| `OrderActions.refusal.idempotency_key_required` | The request was incomplete. Reload and try again. | คำขอไม่สมบูรณ์ โปรดโหลดใหม่แล้วลองอีกครั้ง |
| `OrderActions.refusal.refund_exceeds_payment` | That is more than is left of the payment. | จำนวนเงินมากกว่ายอดคงเหลือของการชำระเงินนั้น |
| `OrderActions.refusal.refund_credit_first` | Refund what was paid too much first. | โปรดคืนเงินที่ชำระเกินก่อน |
| `OrderActions.refusal.invalid_payment` | That payment isn't one of this order's. | การชำระเงินนั้นไม่ใช่ของคำสั่งซื้อนี้ |
| `OrderActions.refusal.invalid_charge` | That charge isn't valid for this. Reload and try again. | ค่าใช้จ่ายนั้นใช้ไม่ได้สำหรับรายการนี้ โปรดโหลดใหม่แล้วลองอีกครั้ง |
| `OrderActions.refusal.invalid_deposit` | That deposit isn't one of this order's. | เงินมัดจำนั้นไม่ใช่ของคำสั่งซื้อนี้ |
| `OrderActions.refusal.deposit_exceeded` | That is more than is left of the deposit ({left}). | จำนวนเงินมากกว่ามัดจำคงเหลือ ({left}) |
| `OrderActions.refusal.no_credit` | There is no credit on this order. | คำสั่งซื้อนี้ไม่มีเครดิต |
| `OrderActions.refusal.already_charged_back` | That payment was already charged back. | การชำระเงินนั้นถูกโต้แย้งไปแล้ว |
| `OrderActions.refusal.already_reversed` | That was already reversed. | รายการนั้นถูกกลับรายการไปแล้ว |
| `OrderActions.refusal.chargeback_exceeds_payment` | That is more than the payment. | จำนวนเงินมากกว่าการชำระเงิน |
| `OrderActions.refusal.write_off_not_kept` | That credit can't be written off now. | ไม่สามารถตัดจำหน่ายเครดิตนั้นได้ในตอนนี้ |
| `OrderActions.refusal.credit_refunded` | What was paid too much was refunded already. | เงินที่ชำระเกินถูกคืนไปแล้ว |
| `OrderActions.refusal.dates_invalid` | Each return must be after its pickup. | เวลาคืนรถต้องอยู่หลังเวลารับรถ |
| `OrderActions.refusal.invalid_request` | The request wasn't complete. Reload and try again. | คำขอไม่สมบูรณ์ โปรดโหลดใหม่แล้วลองอีกครั้ง |
| `OrderActions.refusal.invalid_customer` | Check the customer's phone and email. | โปรดตรวจสอบเบอร์โทรและอีเมลของลูกค้า |
| `OrderActions.working` | Working… | กำลังดำเนินการ… |
| `OrderActions.back` | Back | ย้อนกลับ |
| `OrderActions.page.title` | Order | คำสั่งซื้อ |
| `OrderActions.page.back` | Orders | คำสั่งซื้อ |
| `OrderActions.page.notAllowed` | Your role can't see orders. Ask an owner or a manager. | บทบาทของคุณไม่สามารถดูคำสั่งซื้อได้ โปรดติดต่อเจ้าของร้านหรือผู้จัดการ |
| `OrderActions.page.notFound` | This order doesn't exist in this shop. | ไม่พบคำสั่งซื้อนี้ในร้านนี้ |
| `OrderActions.hold.ranOut` | The hold has run out: the vehicles are no longer held. Confirm to see what the shop's system says, or hold it again. | การกันรถหมดเวลาแล้ว รถไม่ได้ถูกกันไว้อีกต่อไป กดยืนยันเพื่อดูผลจากระบบ หรือกันรถอีกครั้ง |
| `OrderActions.money.paymentTitle` | Take payment | รับชำระเงิน |
| `OrderActions.money.refundTitle` | Refund credit | คืนเงินเครดิต |
| `OrderActions.money.depositTitle` | Take deposit | รับเงินมัดจำ |
| `OrderActions.money.amount` | Amount | จำนวนเงิน |
| `OrderActions.money.amountInvalid` | Type an amount above 0, with no more decimals than the currency has. | โปรดใส่จำนวนเงินมากกว่า 0 และทศนิยมไม่เกินที่สกุลเงินกำหนด |
| `OrderActions.money.method` | Paid by | ชำระโดย |
| `OrderActions.money.note` | Note (optional) | หมายเหตุ (ไม่บังคับ) |
| `OrderActions.money.record` | Record | บันทึก |
| `OrderActions.money.refundConfirm` | Record refund | บันทึกการคืนเงิน |
| `OrderActions.money.refundOf` | Refund of | คืนเงินจากการชำระ |
| `OrderActions.money.refundAny` | Any payment with money paid too much | การชำระใดก็ได้ที่มีเงินชำระเกิน |
| `OrderActions.money.creditNow` | Credit on the order: {amount}. | เครดิตในคำสั่งซื้อ: {amount} |
| `OrderActions.money.dueNow` | Due now {now} · due later {later}. The deposit is never part of this. | ต้องชำระตอนนี้ {now} · ชำระภายหลัง {later} ไม่รวมเงินมัดจำ |
| `OrderActions.money.depositApart` | The deposit is kept apart: never part of the total or what is due. | เงินมัดจำแยกต่างหาก ไม่รวมในยอดรวมหรือยอดที่ต้องชำระ |
| `OrderActions.pickUp.title` | Pick up | รับรถ |
| `OrderActions.pickUp.booked` | Booked {from} → {to} | จองไว้ {from} → {to} |
| `OrderActions.pickUp.takeDeposit` | Take the deposit now ({amount}) | รับเงินมัดจำตอนนี้ ({amount}) |
| `OrderActions.pickUp.depositApart` | Asked once for this rental, never with later months. | เก็บครั้งเดียวสำหรับการเช่านี้ ไม่เก็บซ้ำในเดือนถัดไป |
| `OrderActions.pickUp.noDeposit` | No deposit is asked for. | ไม่มีการเก็บเงินมัดจำ |
| `OrderActions.pickUp.confirm` | Pick up | ยืนยันรับรถ |
| `OrderActions.deposit.title` | Security deposit | เงินมัดจำ |
| `OrderActions.deposit.held` | {amount} held since {date}. | ถือเงินมัดจำ {amount} ตั้งแต่ {date} |
| `OrderActions.deposit.what` | What happens to it | จัดการเงินมัดจำอย่างไร |
| `OrderActions.deposit.deposit_out` | Give it back | คืนเงินมัดจำ |
| `OrderActions.deposit.deposit_capture` | Keep it (in part or whole) | หักเงินมัดจำ (บางส่วนหรือทั้งหมด) |
| `OrderActions.deposit.keptBecomesPayment` | What is kept becomes a payment on the order's open charges. | ส่วนที่หักจะกลายเป็นการชำระค่าใช้จ่ายที่ค้างอยู่ในคำสั่งซื้อ |
| `OrderActions.deposit.confirm.deposit_out` | Give back | คืนเงิน |
| `OrderActions.deposit.confirm.deposit_capture` | Keep | หักเงินมัดจำ |
| `OrderActions.revert.title` | Undo the last step | ย้อนขั้นตอนล่าสุด |
| `OrderActions.revert.intro` | Pick the step to undo. A return with money paid on its charge can't be undone. | เลือกขั้นตอนที่จะย้อน การคืนรถที่มีการชำระค่าใช้จ่ายแล้วไม่สามารถย้อนได้ |
| `OrderActions.revert.pickup` | Undo the pickup of {name} | ย้อนการรับรถ {name} |
| `OrderActions.revert.return` | Undo the return of {name} | ย้อนการคืนรถ {name} |
| `OrderActions.revert.confirm` | Undo | ย้อน |
| `OrderActions.step.archive.title` | Archive order | เก็บคำสั่งซื้อถาวร |
| `OrderActions.step.archive.intro` | The order is closed. It can be unarchived later. | คำสั่งซื้อจะถูกปิด และสามารถยกเลิกการเก็บถาวรภายหลังได้ |
| `OrderActions.step.archive.confirm` | Archive | เก็บถาวร |
| `OrderActions.step.unarchive.title` | Unarchive order | ยกเลิกการเก็บถาวร |
| `OrderActions.step.unarchive.intro` | The order opens again as booked. | คำสั่งซื้อจะเปิดอีกครั้งในสถานะจอง |
| `OrderActions.step.unarchive.confirm` | Unarchive | ยกเลิกการเก็บถาวร |
| `OrderActions.step.unreserve.title` | Back to draft | กลับเป็นแบบร่าง |
| `OrderActions.step.unreserve.intro` | The vehicles are released. Lines and prices stay, to reserve again later. | รถจะถูกปล่อย รายการและราคายังคงอยู่เพื่อจองอีกครั้งภายหลัง |
| `OrderActions.step.unreserve.confirm` | Back to draft | กลับเป็นแบบร่าง |
| `OrderActions.step.restore.title` | Restore as draft | กู้คืนเป็นแบบร่าง |
| `OrderActions.step.restore.intro` | The canceled order comes back as a draft. Nothing is reserved until you reserve it. | คำสั่งซื้อที่ยกเลิกจะกลับมาเป็นแบบร่าง จะยังไม่มีการจองจนกว่าคุณจะจอง |
| `OrderActions.step.restore.confirm` | Restore | กู้คืน |
| `OrderActions.step.write_off.title` | Write off credit | ตัดจำหน่ายเครดิต |
| `OrderActions.step.write_off.intro` | {amount} of credit is written off: the shop keeps it and the balance becomes 0. | เครดิต {amount} จะถูกตัดจำหน่าย ร้านเก็บไว้และยอดคงเหลือเป็น 0 |
| `OrderActions.step.write_off.note` | Why (optional) | เหตุผล (ไม่บังคับ) |
| `OrderActions.step.write_off.confirm` | Write off | ตัดจำหน่าย |
| `OrderActions.history.title` | History | ประวัติ |
| `OrderActions.history.none` | Nothing yet. | ยังไม่มีรายการ |
| `OrderActions.history.by` | by {name} | โดย {name} |
| `OrderActions.history.bySystem` | by the system | โดยระบบ |
| `OrderActions.history.event.draft` | Saved as draft | บันทึกเป็นแบบร่าง |
| `OrderActions.history.event.reserve` | Reserved | จองแล้ว |
| `OrderActions.history.event.add` | Added to the order | เพิ่มในคำสั่งซื้อ |
| `OrderActions.history.event.confirm` | Hold confirmed | ยืนยันการกันรถ |
| `OrderActions.history.event.save` | Order saved | บันทึกคำสั่งซื้อ |
| `OrderActions.history.event.change_dates` | Dates changed | เปลี่ยนวันที่ |
| `OrderActions.history.event.cancel` | Order canceled | ยกเลิกคำสั่งซื้อ |
| `OrderActions.history.event.cancel_rental` | Rental canceled | ยกเลิกการเช่า |
| `OrderActions.history.event.unreserve` | Back to draft | กลับเป็นแบบร่าง |
| `OrderActions.history.event.restore` | Restored as draft | กู้คืนเป็นแบบร่าง |
| `OrderActions.history.event.swap_coupon` | Coupon changed | เปลี่ยนคูปอง |
| `OrderActions.history.event.assign` | Vehicle assigned | กำหนดรถ |
| `OrderActions.history.event.move` | Vehicle moved | ย้ายรถ |
| `OrderActions.history.event.pick_up` | Picked up | รับรถแล้ว |
| `OrderActions.history.event.revert_pickup` | Pickup undone | ย้อนการรับรถ |
| `OrderActions.history.event.return` | Returned | คืนรถแล้ว |
| `OrderActions.history.event.revert_return` | Return undone | ย้อนการคืนรถ |
| `OrderActions.history.event.extend` | Rental extended | ขยายเวลาเช่า |
| `OrderActions.history.event.swap` | Vehicle swapped | เปลี่ยนรถ |
| `OrderActions.history.event.return_early` | Returned early | คืนรถก่อนกำหนด |
| `OrderActions.history.event.edit_return_time` | Return time edited | แก้ไขเวลาคืนรถ |
| `OrderActions.history.event.archive` | Archived | เก็บถาวร |
| `OrderActions.history.event.unarchive` | Unarchived | ยกเลิกการเก็บถาวร |
| `OrderActions.history.event.hold_expired` | Hold ran out | การกันรถหมดเวลา |
| `OrderActions.history.event.expire` | Hold ran out | การกันรถหมดเวลา |
| `OrderActions.history.event.payment` | Payment | ชำระเงิน |
| `OrderActions.history.event.refund` | Refund | คืนเงิน |
| `OrderActions.history.event.withholding` | Withholding tax | ภาษีหัก ณ ที่จ่าย |
| `OrderActions.history.event.reversal` | Reversal | กลับรายการ |
| `OrderActions.history.event.chargeback` | Chargeback | การโต้แย้งการชำระเงิน |
| `OrderActions.history.event.credit_write_off` | Credit written off | ตัดจำหน่ายเครดิต |
| `OrderActions.history.event.credit_applied` | Credit applied | ใช้เครดิต |
| `OrderActions.history.event.deposit_in` | Deposit taken | รับเงินมัดจำ |
| `OrderActions.history.event.deposit_out` | Deposit given back | คืนเงินมัดจำ |
| `OrderActions.history.event.deposit_hold` | Deposit held on card | กันวงเงินมัดจำบนบัตร |
| `OrderActions.history.event.deposit_release` | Deposit hold released | ปล่อยวงเงินมัดจำ |
| `OrderActions.history.event.deposit_capture` | Deposit kept | หักเงินมัดจำ |
| `OrderActions.history.event.price_changed` | Price changed | เปลี่ยนราคา |
| `Nav.new-order` | New order | สร้างคำสั่งซื้อ |
| `Nav.price-check` | Price check | เช็กราคา |
| `OrderPage.more.unarchive` | Unarchive | ยกเลิกการเก็บถาวร |
| `OrderPage.more.coupon` | Change coupon | เปลี่ยนคูปอง |
| `OrderPage.deposit.settle` | Give back or keep | คืนหรือหักมัดจำ |

## Phase 3 stage 9: after the Fable review of PR 106 (3 Dec 2026)

A return dated before now (needs the permission to edit return times and a reason), errors and lost answers said in words, the time step checked, and later months named per rental on New order.

| Key | English | Thai |
| --- | --- | --- |
| `OrderChanges.return.reason` | Why it is dated before now | เหตุผลที่บันทึกเวลาย้อนหลัง |
| `OrderChanges.return.now` | Returned now ({time}). | คืนรถตอนนี้ ({time}) |
| `OrderActions.refusal.back_dated_not_allowed` | A return dated before now needs the permission to edit return times. Return it now, or ask a manager. | การบันทึกคืนรถย้อนหลังต้องมีสิทธิ์แก้ไขเวลาคืนรถ โปรดบันทึกคืนรถตอนนี้ หรือติดต่อผู้จัดการ |
| `OrderActions.refusal.reason_needed` | Say why the return is dated before now. | โปรดระบุเหตุผลที่บันทึกเวลาคืนรถย้อนหลัง |
| `OrderActions.refusal.server_error` | The shop's system couldn't do this. Nothing was changed; your entries are kept. Try again, and tell a manager if it happens again. | ระบบของร้านทำรายการนี้ไม่ได้ ไม่มีการเปลี่ยนแปลงใด ๆ และข้อมูลที่กรอกยังอยู่ โปรดลองอีกครั้ง หากยังเกิดขึ้นอีกโปรดแจ้งผู้จัดการ |
| `OrderActions.refusal.no_answer` | No answer came back (the connection dropped). It may have been saved: check before sending it again. Your entries are kept. | ไม่ได้รับคำตอบกลับ (การเชื่อมต่อขาด) รายการอาจถูกบันทึกแล้ว โปรดตรวจสอบก่อนส่งอีกครั้ง ข้อมูลที่กรอกยังอยู่ |
| `OrderActions.refusal.off_step` | A pickup or return time isn't on the shop's time step. Pick it again from the list. | เวลารับหรือคืนรถไม่ตรงกับช่วงเวลาที่ร้านกำหนด โปรดเลือกเวลาใหม่จากรายการ |
| `NewOrderForm.monthOf` | {name}: Month {n} | {name}: เดือนที่ {n} |

## Phase 3 stage 9: after the re-check of PR 106 (3 Dec 2026)

The refusal a swap answers when staff type their own price without the permission to change prices (`swap_rental_unit`, from the deposit follow-up PR). The words are here first, so the order page says it once that PR merges.

| Key | English | Thai |
| --- | --- | --- |
| `OrderActions.refusal.price_change_not_allowed` | Changing the price needs the permission to change prices. Choose one of the shop's options, or ask a manager. | การเปลี่ยนราคาต้องมีสิทธิ์เปลี่ยนราคา โปรดเลือกตัวเลือกของร้าน หรือติดต่อผู้จัดการ |

## Phase 3 stage 9: a late return with nothing more to pay (Mark, 3 Dec 2026)

A return a few hours late of a booking billed a whole day: late, but the time is already paid for.

| Key | English | Thai |
| --- | --- | --- |
| `OrderChanges.return.nothingToPay` | Late, but nothing more to pay: the time is already paid for. | คืนรถเกินเวลา แต่ไม่มีค่าใช้จ่ายเพิ่ม เพราะเวลานั้นชำระแล้ว |
| `OrderActions.history.returnedLateNothingToPay` | Returned late, nothing to pay | คืนรถเกินเวลา ไม่มีค่าใช้จ่าย |

## Phase 3 stage 10: the Today board, the order list and Settings › Orders (4 Dec 2026)

New Thai lines on the branch `platform/phase-3-stage-10-board`. The English is final. **The Thai is Claude's provisional line; please check.** Words kept from the order page and the Dashboard: ออเดอร์ (order), รับรถ / คืนรถ (pickup / return), เกินกำหนด (overdue), เวลาผ่อนผัน (grace), สาขา (place). "At risk" is มีความเสี่ยง; please say if a shop would say it another way. `Orders.searchPlaceholder` changed: the passport is gone (the list doesn't search one). `Orders.noResults` and `Orders.searchingFor` are gone.

**Questions for Korn:**

1. `Settings.orders.step.minutes` is `{minutes, plural, other {ทุก # นาที}}` ("every # minutes"); is ทุก right for a picker's step, or would ช่วงละ # นาที read better?
2. `Dashboard.board.atRiskIntro` says "may not get their vehicles" as อาจไม่ได้รถตามที่จอง (may not get the vehicle as booked). Does that carry it?

| Key | English | Thai |
| --- | --- | --- |
| `Dashboard.board.title` | {item} · order #{number} | {item} · ออเดอร์ #{number} |
| `Dashboard.board.pickupAt` | Pickup {time} | รับรถ {time} |
| `Dashboard.board.returnAt` | Back {time} | คืนรถ {time} |
| `Dashboard.board.missedAt` | Pickup was due {when} | ถึงเวลารับรถตั้งแต่ {when} |
| `Dashboard.board.lateInGrace` | Due back {when}, within the grace time | ถึงกำหนดคืน {when} ยังอยู่ในเวลาผ่อนผัน |
| `Dashboard.board.lateBy` | Due back {when} · {days, plural, =0 {late today} one {# day late} other {# days late}} | ถึงกำหนดคืน {when} · {days, plural, =0 {เกินกำหนดวันนี้} other {เกินกำหนด # วัน}} |
| `Dashboard.board.atRiskTitle` | Bookings at risk | การจองที่มีความเสี่ยง |
| `Dashboard.board.atRiskIntro` | {count, plural, one {# booking in the next 9 days may not get its vehicle:} other {# bookings in the next 9 days may not get their vehicles:}} | {count, plural, other {# การจองใน 9 วันข้างหน้าอาจไม่ได้รถตามที่จอง:}} |
| `Dashboard.board.atRiskOpen` | See all bookings at risk in Orders | ดูการจองที่มีความเสี่ยงทั้งหมดในหน้าออเดอร์ |
| `Dashboard.board.flags.atRisk` | At risk | มีความเสี่ยง |
| `Dashboard.board.flags.shortage` | No vehicle yet | ยังไม่มีรถ |
| `Dashboard.board.reasons.repair` | vehicle in repair | รถอยู่ระหว่างซ่อม |
| `Dashboard.board.reasons.lost` | vehicle marked lost | รถถูกแจ้งว่าสูญหาย |
| `Dashboard.board.reasons.not_in_fleet` | vehicle sold or retired | รถขายหรือปลดระวางแล้ว |
| `Dashboard.board.reasons.overdue` | vehicle still out on an overdue rental | รถยังไม่คืนจากการเช่าที่เกินกำหนด |
| `Dashboard.board.reasons.turnaround_short` | short turnaround after a late return | เวลาเตรียมรถไม่พอหลังคืนช้า |
| `Dashboard.board.reasons.extra_elsewhere` | its vehicle is now at another place | รถหลักอยู่อีกสาขาแล้ว |
| `Orders.searchPlaceholder` | Order number, name, phone or plate | เลขออเดอร์ ชื่อ เบอร์โทร หรือทะเบียนรถ |
| `Orders.newOrder` | New order | ออเดอร์ใหม่ |
| `Orders.count` | {count, plural, =0 {No orders} one {# order} other {# orders}} | {count, plural, =0 {ไม่มีออเดอร์} other {# ออเดอร์}} |
| `Orders.countFor` | {count, plural, =0 {No orders} one {# order} other {# orders}} for “{query}” | {count, plural, =0 {ไม่มีออเดอร์} other {# ออเดอร์}} ที่ตรงกับ “{query}” |
| `Orders.noMatch` | No orders match. Try fewer filters, or search by order number, name, phone or plate. | ไม่พบออเดอร์ที่ตรงกัน ลองลดตัวกรอง หรือค้นหาด้วยเลขออเดอร์ ชื่อ เบอร์โทร หรือทะเบียนรถ |
| `Orders.notAllowed` | The order list is for owners, managers and staff: it shows customers and money. | รายการออเดอร์สำหรับเจ้าของ ผู้จัดการ และพนักงานเท่านั้น เพราะแสดงข้อมูลลูกค้าและยอดเงิน |
| `Orders.invalid` | That search or filter could not be read. Clear the filters and try again. | อ่านคำค้นหาหรือตัวกรองนี้ไม่ได้ กรุณาล้างตัวกรองแล้วลองอีกครั้ง |
| `Orders.mixed` | Mixed | หลายสถานะ |
| `Orders.noCustomer` | No customer | ไม่มีลูกค้า |
| `Orders.moreFilters` | More filters | ตัวกรองเพิ่มเติม |
| `Orders.moreFiltersCount` | More filters ({count} on) | ตัวกรองเพิ่มเติม (ใช้อยู่ {count}) |
| `Orders.full.status` | Status | สถานะ |
| `Orders.full.payment` | Payment | การชำระเงิน |
| `Orders.full.channel` | Booked from | จองผ่าน |
| `Orders.full.flags` | Needs attention | ต้องดูแล |
| `Orders.full.place` | Place | สาขา |
| `Orders.full.anyPlace` | Any place | ทุกสาขา |
| `Orders.full.from` | Rentals from | เช่าตั้งแต่ |
| `Orders.full.to` | Rentals to | เช่าถึง |
| `Orders.full.datesHelp` | Dates show orders with a rental on any of those days, in the shop’s time zone. | วันที่จะแสดงออเดอร์ที่มีการเช่าในวันใดวันหนึ่งในช่วงนั้น ตามเขตเวลาของร้าน |
| `Orders.full.sort` | Sort by | เรียงตาม |
| `Orders.full.direction` | Order | ลำดับ |
| `Orders.full.apply` | Apply filters | ใช้ตัวกรอง |
| `Orders.full.clear` | Clear filters | ล้างตัวกรอง |
| `Orders.sort.default` | Default | ค่าเริ่มต้น |
| `Orders.sort.created_at` | Date made | วันที่สร้าง |
| `Orders.sort.number` | Order number | เลขออเดอร์ |
| `Orders.sort.pickup` | Pickup | วันรับรถ |
| `Orders.sort.return` | Return | วันคืนรถ |
| `Orders.sort.asc` | Earliest first | เก่าไปใหม่ |
| `Orders.sort.desc` | Latest first | ใหม่ไปเก่า |
| `Orders.payment.none` | Nothing charged | ไม่มียอดเรียกเก็บ |
| `Orders.payment.unpaid` | Unpaid | ยังไม่ชำระ |
| `Orders.payment.partly_paid` | Part paid | ชำระบางส่วน |
| `Orders.payment.paid` | Paid | ชำระแล้ว |
| `Orders.payment.credit` | Credit | มีเครดิต |
| `Orders.owing` | {status}: {amount} due | {status}: ค้าง {amount} |
| `Orders.flags.atRisk` | At risk | มีความเสี่ยง |
| `Orders.flags.shortage` | Short | ขาดรถ |
| `Orders.flags.overdue` | Overdue | เกินกำหนด |
| `Orders.col.order` | Order | ออเดอร์ |
| `Orders.col.customer` | Customer | ลูกค้า |
| `Orders.col.dates` | Pickup → return | รับรถ → คืนรถ |
| `Orders.col.vehicles` | Vehicles | รถ |
| `Orders.col.money` | Total | ยอดรวม |
| `Orders.pages` | Pages | หน้า |
| `Orders.previous` | Previous | ก่อนหน้า |
| `Orders.next` | Next | ถัดไป |
| `Orders.pageOf` | Page {page} of {pages} | หน้า {page} จาก {pages} |
| `Settings.nav.orders` | Orders | ออเดอร์ |
| `Settings.orders.title` | Orders | ออเดอร์ |
| `Settings.orders.intro` | How orders run in your shop: the time steps staff pick from, late returns and their alerts, archiving, swaps, and what staff may do. | การทำงานของออเดอร์ในร้าน: ช่วงเวลาที่พนักงานเลือกได้ การคืนรถช้าและการแจ้งเตือน การเก็บเข้าคลัง การเปลี่ยนรถ และสิ่งที่พนักงานทำได้ |
| `Settings.orders.saveSettings` | Save order settings | บันทึกการตั้งค่าออเดอร์ |
| `Settings.orders.savePermissions` | Save staff permissions | บันทึกสิทธิ์ของพนักงาน |
| `Settings.orders.step.minutes` | {minutes, plural, one {Every minute} other {Every # minutes}} | {minutes, plural, other {ทุก # นาที}} |
| `Settings.orders.step.hour` | Every hour | ทุกชั่วโมง |
| `Settings.orders.times.title` | Times | เวลา |
| `Settings.orders.times.intro` | Applies to every new choice. Times already saved are kept as they are. | มีผลกับการเลือกครั้งใหม่ทุกครั้ง เวลาที่บันทึกไว้แล้วจะคงเดิม |
| `Settings.orders.times.step` | Time step for pickup and return times | ช่วงเวลาสำหรับเวลารับและคืนรถ |
| `Settings.orders.times.stepHelp` | Every date-and-time picker lists times this far apart: New order, the order page and the price checks. | ตัวเลือกวันและเวลาทุกจุดจะแสดงเวลาตามช่วงนี้: ออเดอร์ใหม่ หน้าออเดอร์ และการเช็กราคา |
| `Settings.orders.times.grace` | Grace time for late returns (minutes) | เวลาผ่อนผันเมื่อคืนรถช้า (นาที) |
| `Settings.orders.times.graceHelp` | A vehicle back within this time after its return time has no late charge, and no overdue alert is sent. 0 to 1,440. | รถที่คืนภายในเวลานี้หลังเวลาคืนจะไม่มีค่าปรับคืนช้า และไม่มีการแจ้งเตือนเกินกำหนด 0 ถึง 1,440 |
| `Settings.orders.alerts.title` | Overdue alerts and emails | การแจ้งเตือนเกินกำหนดและอีเมล |
| `Settings.orders.alerts.intro` | A vehicle not back on time is on the Dashboard at once. Alerts then repeat on the days you choose, counted from the end of the grace time. | รถที่ไม่คืนตามเวลาจะขึ้นที่แดชบอร์ดทันที จากนั้นจะแจ้งเตือนซ้ำตามวันที่เลือก นับจากสิ้นสุดเวลาผ่อนผัน |
| `Settings.orders.alerts.staffDays` | Alert the shop after (days) | แจ้งเตือนร้านหลังจาก (วัน) |
| `Settings.orders.alerts.staffDaysHelp` | Days overdue, separated by commas, e.g. 1, 3, 15, 30. Up to 10 days, each 1 to 365. Blank: no repeat alerts. | จำนวนวันที่เกินกำหนด คั่นด้วยจุลภาค เช่น 1, 3, 15, 30 ได้สูงสุด 10 ค่า ค่าละ 1 ถึง 365 เว้นว่าง: ไม่แจ้งเตือนซ้ำ |
| `Settings.orders.alerts.customerDays` | Remind the customer after (days) | เตือนลูกค้าหลังจาก (วัน) |
| `Settings.orders.alerts.customerDaysHelp` | Optional, in the same way. Blank: customers get no overdue reminders. | ไม่บังคับ ใส่แบบเดียวกัน เว้นว่าง: ลูกค้าจะไม่ได้รับการเตือนเกินกำหนด |
| `Settings.orders.alerts.endOfRental` | Email the customer when a rental ends and the vehicle is not back | ส่งอีเมลถึงลูกค้าเมื่อหมดเวลาเช่าแต่ยังไม่คืนรถ |
| `Settings.orders.alerts.endOfRentalHelp` | Sent to customers with an email address, in their language. | ส่งถึงลูกค้าที่มีอีเมล เป็นภาษาของลูกค้า |
| `Settings.orders.alerts.sendingOff` | Emails are not sent yet: until they are switched on in a later update, alerts show on the Dashboard only. | ยังไม่มีการส่งอีเมล จนกว่าจะเปิดใช้ในการอัปเดตครั้งต่อไป การแจ้งเตือนจะแสดงที่แดชบอร์ดเท่านั้น |
| `Settings.orders.archive.title` | Archiving | การเก็บเข้าคลัง |
| `Settings.orders.archive.intro` | Finished orders leave the everyday lists on their own once everything is back and settled. | ออเดอร์ที่เสร็จแล้วจะออกจากรายการประจำวันเองเมื่อคืนรถครบและชำระเงินเรียบร้อย |
| `Settings.orders.archive.days` | Archive settled orders after (days) | เก็บออเดอร์ที่ชำระครบเข้าคลังหลังจาก (วัน) |
| `Settings.orders.archive.daysHelp` | Days after the last return, 1 to 365. An order with money owed or paid too much is never archived on its own. | จำนวนวันหลังคืนรถครั้งสุดท้าย 1 ถึง 365 ออเดอร์ที่ยังค้างชำระหรือมีเงินชำระเกินจะไม่ถูกเก็บเข้าคลังเอง |
| `Settings.orders.swap.title` | Swapping a vehicle mid-rental | การเปลี่ยนรถระหว่างเช่า |
| `Settings.orders.swap.intro` | The choices staff get when they swap a vehicle that is out, and which is picked first. | ตัวเลือกที่พนักงานใช้ได้เมื่อเปลี่ยนรถที่ออกไปแล้ว และตัวเลือกที่เลือกไว้ก่อน |
| `Settings.orders.swap.options` | How the new vehicle may be charged | วิธีคิดเงินรถคันใหม่ที่ใช้ได้ |
| `Settings.orders.swap.default` | Picked first | เลือกไว้ก่อน |
| `Settings.orders.swap.keepDiscount` | Keep the order’s discount on the new vehicle | คงส่วนลดของออเดอร์ไว้กับรถคันใหม่ |
| `Settings.orders.swap.keepDiscountHelp` | Off: the new vehicle is charged at its own price. | ปิด: คิดราคารถคันใหม่ตามราคาของรถคันนั้น |
| `Settings.orders.swap.leftover` | If the new vehicle costs less, the difference may be | หากรถคันใหม่ราคาถูกกว่า ส่วนต่างสามารถ |
| `Settings.orders.swap.leftoverHelp` | Also used when a vehicle comes back early. A refund needs the staff permission below. | ใช้กับการคืนรถก่อนกำหนดด้วย การคืนเงินต้องมีสิทธิ์ของพนักงานด้านล่าง |
| `Settings.orders.swap.leftoverDefault` | Picked first for the difference | ส่วนต่างเลือกไว้ก่อน |
| `Settings.orders.permissions.title` | Staff permissions | สิทธิ์ของพนักงาน |
| `Settings.orders.permissions.intro` | What staff may do beyond everyday orders. Owners and managers can always do all of these. Each change is recorded. | สิ่งที่พนักงานทำได้นอกเหนือจากงานออเดอร์ประจำวัน เจ้าของและผู้จัดการทำได้ทุกข้อเสมอ ทุกการเปลี่ยนแปลงจะถูกบันทึก |
| `Settings.orders.permissions.staff_can_change_price` | Change a price | เปลี่ยนราคา |
| `Settings.orders.permissions.staff_can_change_price_help` | Always with a reason, kept on the order. | ต้องระบุเหตุผลทุกครั้ง และเก็บไว้ในออเดอร์ |
| `Settings.orders.permissions.staff_can_waive_late_charge` | Waive a late-return charge | ยกเว้นค่าปรับคืนรถช้า |
| `Settings.orders.permissions.staff_can_waive_late_charge_help` | With a reason. | ต้องระบุเหตุผล |
| `Settings.orders.permissions.staff_can_edit_return_time` | Edit a recorded return time | แก้ไขเวลาคืนรถที่บันทึกไว้ |
| `Settings.orders.permissions.staff_can_edit_return_time_help` | Also needed to record a return at a time before now, with a reason. | จำเป็นสำหรับการบันทึกการคืนรถย้อนหลังด้วย โดยต้องระบุเหตุผล |
| `Settings.orders.permissions.staff_can_revert` | Undo the last step of an order | ย้อนขั้นตอนล่าสุดของออเดอร์ |
| `Settings.orders.permissions.staff_can_revert_help` | Back from picked up to reserved, or from returned to picked up. | ย้อนจากรับรถแล้วเป็นจองแล้ว หรือจากคืนรถแล้วเป็นรับรถแล้ว |
| `Settings.orders.permissions.staff_can_refund` | Refund money | คืนเงิน |
| `Settings.orders.permissions.staff_can_refund_help` | Off: after an early return or a cheaper swap by staff, what is paid too much waits for a manager to refund it. | ปิด: เมื่อพนักงานรับคืนรถก่อนกำหนดหรือเปลี่ยนเป็นรถที่ถูกกว่า เงินที่ชำระเกินจะรอให้ผู้จัดการคืน |
| `Settings.orders.permissions.staff_can_write_off_credit` | Write off a credit | ตัดเครดิตทิ้ง |
| `Settings.orders.permissions.staff_can_write_off_credit_help` | Close an order’s leftover credit without paying it back. | ปิดเครดิตที่เหลือของออเดอร์โดยไม่คืนเงิน |
| `Settings.orders.errors.timeStep` | Choose one of the listed steps. | กรุณาเลือกช่วงเวลาจากรายการ |
| `Settings.orders.errors.grace` | Enter whole minutes from 0 to 1,440. | กรุณาใส่จำนวนนาทีเต็ม 0 ถึง 1,440 |
| `Settings.orders.errors.dayList` | Enter up to 10 whole days from 1 to 365, separated by commas, or leave it blank. | กรุณาใส่จำนวนวันเต็ม 1 ถึง 365 ได้สูงสุด 10 ค่า คั่นด้วยจุลภาค หรือเว้นว่าง |
| `Settings.orders.errors.archive` | Enter whole days from 1 to 365. | กรุณาใส่จำนวนวันเต็ม 1 ถึง 365 |
| `Settings.orders.errors.swapNone` | Keep at least one way to charge a swap. | ต้องเลือกวิธีคิดเงินการเปลี่ยนรถอย่างน้อยหนึ่งวิธี |
| `Settings.orders.errors.swapDefault` | The choice picked first must be one of those ticked. | ตัวเลือกที่เลือกไว้ก่อนต้องเป็นหนึ่งในตัวเลือกที่ติ๊กไว้ |
| `Settings.orders.errors.leftoverNone` | Keep at least one choice for the difference. | ต้องเลือกวิธีจัดการส่วนต่างอย่างน้อยหนึ่งวิธี |
| `Settings.orders.errors.leftoverDefault` | The choice picked first must be one of those ticked. | ตัวเลือกที่เลือกไว้ก่อนต้องเป็นหนึ่งในตัวเลือกที่ติ๊กไว้ |
| `Settings.orders.errors.ownerOrManager` | Only an owner or a manager can change the order settings. | เฉพาะเจ้าของหรือผู้จัดการเท่านั้นที่เปลี่ยนการตั้งค่าออเดอร์ได้ |
| `Settings.orders.errors.tryAgain` | Someone else is saving at the same moment. Nothing was saved: try again. | มีผู้อื่นกำลังบันทึกในเวลาเดียวกัน ยังไม่ได้บันทึก กรุณาลองอีกครั้ง |
| `Settings.orders.errors.saveFailed` | Could not save. Nothing was changed: try again. | บันทึกไม่สำเร็จ ไม่มีการเปลี่ยนแปลง กรุณาลองอีกครั้ง |

### After the review of PR 109 (4 Dec 2026)

`Dashboard.board.lateSince` is new (a late return with no day count yet). `Dashboard.board.atRiskIntro` changed: it now counts pickups on the board (missed ones included), as การรับรถ # รายการบนกระดาน; please check that กระดาน (board) reads naturally for the Dashboard.

| Key | English | Thai |
| --- | --- | --- |
| `Dashboard.board.lateSince` | Due back {when} · late | ถึงกำหนดคืน {when} · เกินกำหนด |
| `Dashboard.board.atRiskIntro` | {count, plural, one {# pickup on the board may not get its vehicle:} other {# pickups on the board may not get their vehicles:}} | {count, plural, other {การรับรถ # รายการบนกระดานอาจไม่ได้รถตามที่จอง:}} |

## Order follow-ups: staff price change, Change bike, deposit to hand back (4 Dec 2026)

New order's price change with its reason (shown only to members who may change a price), the order page's Change bike before pickup, and two deposit lines (more held than is asked now; an order with no rental). 18 strings. The price change's reason is optional (Mark, 4 Dec 2026).

| Key | English | Thai |
| --- | --- | --- |
| `NewOrderForm.price.change` | Change price | เปลี่ยนราคา |
| `NewOrderForm.price.amount` | New price | ราคาใหม่ |
| `NewOrderForm.price.reason` | Why the price changed (optional) | เหตุผลที่เปลี่ยนราคา (ไม่บังคับ) |
| `NewOrderForm.price.undo` | Keep the price | ใช้ราคาเดิม |
| `NewOrderForm.price.invalid` | Type the price as a number, e.g. 450 or 450.50. | พิมพ์ราคาเป็นตัวเลข เช่น 450 หรือ 450.50 |
| `NewOrderForm.price.was` | Was {amount} | เดิม {amount} |
| `OrderActions.refusal.price_too_high` | A price can only be lowered here: type no more than the line comes to now. | ลดราคาได้อย่างเดียว: ใส่ราคาไม่เกินราคาของรายการนี้ตอนนี้ |
| `OrderPage.rentalAction.assign_unit` | Change bike | เปลี่ยนรถ |
| `OrderChanges.assign.title` | Bike for {name} | รถสำหรับ {name} |
| `OrderChanges.assign.current` | Now: {plate} | ตอนนี้: {plate} |
| `OrderChanges.assign.none` | No bike yet: the rental is short of one. | ยังไม่มีรถ: รายการนี้ขาดรถอยู่หนึ่งคัน |
| `OrderChanges.assign.to` | Give it | ให้คันนี้ |
| `OrderChanges.assign.any` | The best free one | คันที่ว่างและเหมาะที่สุด |
| `OrderChanges.assign.noUnits` | No other bike of this model is free at this place for these dates. | ไม่มีรถรุ่นนี้คันอื่นว่างที่สาขานี้ในวันดังกล่าว |
| `OrderChanges.assign.samePrice` | The same model costs the same: nothing is charged or credited. | รถรุ่นเดียวกันราคาเท่ากัน: ไม่มีการเรียกเก็บหรือคืนเงิน |
| `OrderChanges.assign.confirm` | Set bike | ตั้งรถ |
| `OrderPage.deposit.toHandBack` | {amount} to hand back | ต้องคืนลูกค้า {amount} |
| `OrderPage.deposit.orderOwn` | This order's deposit | เงินมัดจำของออเดอร์นี้ |

## Order follow-ups: a price change kept through a re-price (4 Dec 2026)

After the review of PR 110: a staff price change carried by a re-price, in History. 2 strings.

| Key | English | Thai |
| --- | --- | --- |
| `OrderActions.history.event.price_change_kept` | Price change kept | คงการเปลี่ยนราคาไว้ |
| `OrderActions.history.priceChangeKept` | Price change kept ({percent} off) | คงการเปลี่ยนราคาไว้ (ลด {percent}) |

## Order follow-ups: a special price made shorter, same-price swaps (4 Dec 2026)

After the re-check of PR 110 (Mark's decisions of 4 Dec 2026): the choice when a rental with a special price gets shorter, the same-price swap, and a dropped change in History. 12 strings.

| Key | English | Thai |
| --- | --- | --- |
| `OrderChanges.special.intro` | This rental has a special price ({amount} for {days} days, {percent} off). | รายการเช่านี้มีราคาพิเศษ ({amount} สำหรับ {days} วัน ลด {percent}) |
| `OrderChanges.special.recalculate` | Recalculate at the standard price for the days used | คิดใหม่ตามราคาปกติสำหรับวันที่ใช้จริง |
| `OrderChanges.special.keep` | Keep the special price (the same % off) for the days used | คงราคาพิเศษ (ลดเท่าเดิม) สำหรับวันที่ใช้จริง |
| `OrderChanges.special.new` | Set a new price | ตั้งราคาใหม่ |
| `OrderChanges.special.amount` | New price for the days used | ราคาใหม่สำหรับวันที่ใช้จริง |
| `OrderChanges.special.reason` | Why (optional) | เหตุผล (ไม่บังคับ) |
| `OrderChanges.special.recalculateNote` | The special price was for the longer rental: the days used are charged at the standard price. | ราคาพิเศษใช้กับการเช่าระยะยาว: วันที่ใช้จริงคิดตามราคาปกติ |
| `OrderChanges.special.keepNote` | The days used keep the same percentage off. | วันที่ใช้จริงได้ส่วนลดเท่าเดิม |
| `OrderChanges.special.newNote` | A new price for the days used, kept with your name in History. | ราคาใหม่สำหรับวันที่ใช้จริง บันทึกพร้อมชื่อของคุณในประวัติ |
| `OrderChanges.special.difference` | For the days used | สำหรับวันที่ใช้จริง |
| `OrderChanges.swap.samePrice` | Same price: only the vehicle changes. Nothing is charged or credited. | ราคาเท่ากัน: เปลี่ยนเฉพาะรถ ไม่มีการเรียกเก็บหรือคืนเงิน |
| `OrderActions.history.event.price_change_dropped` | Special price dropped: standard price | ยกเลิกราคาพิเศษ: คิดราคาปกติ |

## Order follow-ups: a special price restored (4 Dec 2026)

After the re-check of PR 110 at `c1d3396`: History when an early return that dropped a special price is undone. 1 string.

| Key | English | Thai |
| --- | --- | --- |
| `OrderActions.history.event.price_change_restored` | Special price restored (early return undone) | คืนราคาพิเศษ (ยกเลิกการคืนรถก่อนกำหนด) |

## Phase 3, stage 11: the calendar (4 Dec 2026)

The unit timeline (Gantt) and the month calendar: views, the refusals of a drag in words, the states said beside each booking, and the calendar links. 52 strings. The dialogs a drag opens are the order page's, already on this list.

| Key | English | Thai |
| --- | --- | --- |
| `Dashboard.calendar` | Calendar | ปฏิทิน |
| `Nav.calendar` | Calendar | ปฏิทิน |
| `Calendar.title` | Calendar | ปฏิทิน |
| `Calendar.views` | Calendar views | มุมมองปฏิทิน |
| `Calendar.timeline` | Vehicles | รายคัน |
| `Calendar.month` | Month | รายเดือน |
| `Calendar.place` | Place | สาขา |
| `Calendar.allPlaces` | All places | ทุกสาขา |
| `Calendar.previousWeek` | Previous week | สัปดาห์ก่อน |
| `Calendar.nextWeek` | Next week | สัปดาห์ถัดไป |
| `Calendar.today` | Today | วันนี้ |
| `Calendar.previousMonth` | Previous month | เดือนก่อน |
| `Calendar.thisMonth` | This month | เดือนนี้ |
| `Calendar.nextMonth` | Next month | เดือนถัดไป |
| `Calendar.notAllowed` | Your role can't see the calendar. | บทบาทของคุณดูปฏิทินไม่ได้ |
| `Calendar.howToDrag` | Drag a booking to another vehicle to change its vehicle, or drag its right edge to change when it ends. You confirm every change before it is saved. | ลากการจองไปยังรถคันอื่นเพื่อเปลี่ยนรถ หรือลากขอบขวาเพื่อเปลี่ยนเวลาคืนรถ ทุกการเปลี่ยนแปลงต้องยืนยันก่อนบันทึก |
| `Calendar.readOnlyPhone` | On a phone the calendar only shows bookings: tap one to open its order. Change bookings on a computer or on the order page. | บนโทรศัพท์ปฏิทินแสดงการจองเท่านั้น แตะการจองเพื่อเปิดออเดอร์ เปลี่ยนการจองได้บนคอมพิวเตอร์หรือในหน้าออเดอร์ |
| `Calendar.readOnlyRole` | You can see bookings here; owners, managers and staff change them. | คุณดูการจองได้ที่นี่ เจ้าของ ผู้จัดการ และพนักงานเป็นผู้เปลี่ยนแปลง |
| `Calendar.refusedPrefix` | Not moved ({what}): | ไม่ได้ย้าย ({what}): |
| `Calendar.openFailed` | The order couldn't be opened. Nothing was changed: try again. | เปิดออเดอร์ไม่ได้ ไม่มีการเปลี่ยนแปลง ลองอีกครั้ง |
| `Calendar.opening` | Opening the order… | กำลังเปิดออเดอร์… |
| `Calendar.vehicle` | Vehicle | รถ |
| `Calendar.now` | Now | ตอนนี้ |
| `Calendar.unassigned` | No vehicle yet | ยังไม่มีรถ |
| `Calendar.held` | Held order | ออเดอร์ที่กันไว้ |
| `Calendar.short` | short {count, plural, one {# vehicle} other {# vehicles}} | ขาดรถ {count, plural, other {# คัน}} |
| `Calendar.noVehicles` | No vehicles at this place. | ไม่มีรถที่สาขานี้ |
| `Calendar.legend` | Each booking says its order number and where it stands (held, reserved, out, overdue, returned). A red line marks now; dashed grey is off the road. | การจองแต่ละรายการแสดงเลขออเดอร์และสถานะ (กันไว้ จองแล้ว ออกไปแล้ว เกินกำหนด คืนแล้ว) เส้นสีแดงคือเวลาปัจจุบัน แถบเทาเส้นประคือรถงดใช้งาน |
| `Calendar.pickup` | Pickup | รับรถ |
| `Calendar.return` | Return | คืนรถ |
| `Calendar.nothingThisMonth` | No pickups or returns this month. | ไม่มีการรับหรือคืนรถในเดือนนี้ |
| `Calendar.unitStatus.repair` | In repair | กำลังซ่อม |
| `Calendar.unitStatus.lost` | Marked lost | แจ้งหาย |
| `Calendar.state.held` | held | กันไว้ |
| `Calendar.state.reserved` | reserved | จองแล้ว |
| `Calendar.state.out` | out | ออกไปแล้ว |
| `Calendar.state.returned` | returned | คืนแล้ว |
| `Calendar.state.cancelled` | cancelled | ยกเลิกแล้ว |
| `Calendar.state.expired` | expired | หมดเวลาแล้ว |
| `Calendar.state.overdue` | overdue | เกินกำหนด |
| `Calendar.state.downtime` | Off the road | งดใช้งาน |
| `Calendar.refusal.read_only` | Bookings can't be changed here. | เปลี่ยนการจองที่นี่ไม่ได้ |
| `Calendar.refusal.not_movable` | Only a held, reserved or out booking can be moved. | ย้ายได้เฉพาะการจองที่กันไว้ จองแล้ว หรือออกไปแล้ว |
| `Calendar.refusal.other_model` | Before pickup a booking moves only to a vehicle of the same model. To change the model, change the order on its page. | ก่อนรับรถ ย้ายการจองได้เฉพาะรถรุ่นเดียวกัน หากต้องการเปลี่ยนรุ่น ให้แก้ที่หน้าออเดอร์ |
| `Calendar.refusal.other_place` | That vehicle is at another place. | รถคันนั้นอยู่ที่สาขาอื่น |
| `Calendar.refusal.not_a_vehicle` | A booking can only move to a vehicle. | ย้ายการจองได้เฉพาะไปยังรถ |
| `Calendar.refusal.overdue` | This rental is overdue: return it first, then book again. | รายการเช่านี้เกินกำหนด: รับคืนก่อนแล้วค่อยจองใหม่ |
| `Calendar.refusal.out_shorter` | This vehicle is out. It comes back earlier only by being returned: use Return early on the order page. | รถคันนี้ออกไปแล้ว คืนเร็วขึ้นได้ด้วยการรับคืนเท่านั้น: ใช้ "คืนก่อนกำหนด" ในหน้าออเดอร์ |
| `Calendar.refusal.end_before_start` | The return must be after the pickup. | เวลาคืนต้องอยู่หลังเวลารับ |
| `Calendar.refusal.downtime` | This vehicle is off the road from {from} to {to}. | รถคันนี้งดใช้งานตั้งแต่ {from} ถึง {to} |
| `Calendar.refusal.unavailable.repair` | That vehicle is in repair. | รถคันนั้นกำลังซ่อม |
| `Calendar.refusal.unavailable.lost` | That vehicle is marked lost. | รถคันนั้นถูกแจ้งหาย |

## Phase 3 stage 12 part A: customer coupons (5 Dec 2026)

"Uses per customer" on the coupon form and in its History, the returning-customer discount in New order's totals, and Retire offered for a service on orders. 12 strings. ลูกค้าเก่า follows the returning-customer card already in `th.json` (`Settings.pricing.returning.*`); ปลดระวาง follows the vehicle screens.

| Key | English | Thai |
| --- | --- | --- |
| `Settings.coupons.maxUsesPerCustomer` | Uses per customer | จำนวนครั้งต่อลูกค้า |
| `Settings.coupons.maxUsesPerCustomerHelp` | How many bookings one customer can use it on. A booking with no customer can’t use it. A cancelled booking gives its use back. Empty: no limit. | ลูกค้าหนึ่งคนใช้คูปองนี้ได้กี่การจอง การจองที่ไม่มีชื่อลูกค้าใช้คูปองนี้ไม่ได้ การจองที่ยกเลิกจะคืนสิทธิ์การใช้ เว้นว่าง: ไม่จำกัด |
| `Settings.coupons.history.maxUsesPerCustomer` | {who} set the uses per customer of {code} to {uses} | {who} ตั้งจำนวนครั้งต่อลูกค้าของ {code} เป็น {uses} |
| `Settings.coupons.history.maxUsesPerCustomerCleared` | {who} set the uses per customer of {code} to no limit | {who} ตั้งจำนวนครั้งต่อลูกค้าของ {code} เป็นไม่จำกัด |
| `NewOrderForm.returningDiscount` | Includes the returning-customer discount | รวมส่วนลดลูกค้าเก่าแล้ว |
| `FormErrors.serviceOnOrders` | This service is on orders, so it can't be deleted: those orders keep it. You can retire it instead: it can't be booked or offered with a vehicle any more. | บริการนี้อยู่ในออเดอร์ จึงลบไม่ได้ เพราะออเดอร์เหล่านั้นยังต้องใช้ คุณปลดระวางแทนได้: บริการจะจองไม่ได้และไม่ถูกเสนอพร้อมรถอีก |
| `Products.retireInstead` | Retire instead | ปลดระวางแทน |
| `Products.retireConfirm` | Retire this service? It can't be booked or offered with a vehicle any more. Orders that have it keep it, and you can bring it back later. | ปลดระวางบริการนี้? บริการจะจองไม่ได้และไม่ถูกเสนอพร้อมรถอีก ออเดอร์ที่มีบริการนี้ยังเก็บไว้เหมือนเดิม และนำกลับมาใช้ได้ภายหลัง |
| `Products.retiredTitle` | Retired | ปลดระวางแล้ว |
| `Products.retiredOn` | Retired on {date}. It can't be booked or offered with a vehicle. Orders that have it keep it. Find it under Show: Retired. | ปลดระวางเมื่อ {date} จองไม่ได้และไม่ถูกเสนอพร้อมรถ ออเดอร์ที่มีบริการนี้ยังเก็บไว้ ดูได้ที่ แสดง: ปลดระวาง |
| `Products.bringBack` | Bring back | นำกลับมาใช้ |
| `OrderActions.refusal.coupon_not_combinable_with_returning` | This order already has the returning-customer discount, and this coupon can't be combined with it. The order keeps the returning-customer discount. | คำสั่งซื้อนี้ได้ส่วนลดลูกค้าเก่าแล้ว และคูปองนี้ใช้ร่วมกับส่วนลดนั้นไม่ได้ คำสั่งซื้อจึงยังได้ส่วนลดลูกค้าเก่าเหมือนเดิม |

## Phase 3 stage 12 part B: Thai help articles (5 Dec 2026)

**No new or changed strings in `th.json`** in part B. What is new is the first set of Thai help articles, Claude's translations, for Korn's review. They quote `th.json` word for word (checked by `apps/platform/tests/help-articles.test.ts`), so a change to a quoted line in `th.json` is made in the article too.

| Article (`docs/help/th/…`) | English original |
| --- | --- |
| `calendar/vehicle-timeline.md` | `docs/help/en/calendar/vehicle-timeline.md` |
| `calendar/month-calendar.md` | `docs/help/en/calendar/month-calendar.md` |
| `coupons/uses-per-customer.md` | `docs/help/en/coupons/uses-per-customer.md` |
| `pricing-settings/returning-customer-discount.md` | `docs/help/en/pricing-settings/returning-customer-discount.md` |
| `products/retire-a-service.md` | `docs/help/en/products/retire-a-service.md` |
| `orders/take-a-payment.md` | `docs/help/en/orders/take-a-payment.md` |
| `orders/refund-or-write-off-credit.md` | `docs/help/en/orders/refund-or-write-off-credit.md` |

**Questions for Korn, found while writing them** (`th.json` not changed until you answer):

1. **Write off credit** has two words: `OrderPage.more.write_off` and `Settings.orders.permissions.staff_can_write_off_credit` say ตัดเครดิตทิ้ง, while the dialog (`OrderActions.step.write_off.title`, `intro`, `confirm`) and `OrderActions.refusal.credit`, `write_off_not_kept` say ตัดจำหน่าย. Which one?
2. **Return early**: the button (`OrderPage.rentalAction.return_early`) is คืนรถก่อนกำหนด, but `Calendar.refusal.out_shorter` and `OrderChanges.early.confirm` say คืนก่อนกำหนด. Same words everywhere?
3. **Back to draft**: `OrderPage.more.unreserve` says กลับเป็นฉบับร่าง, the dialog (`OrderActions.step.unreserve`) กลับเป็นแบบร่าง.
4. **Order** is ออเดอร์ on most screens but คำสั่งซื้อ in `OrderActions` (refusals, money dialogs) and `Nav.new-order`. The articles use ออเดอร์ in their own sentences and quote คำสั่งซื้อ where the screen says it.
5. **Swap vehicle** (`OrderPage.rentalAction.swap`) and **Change bike** (`assign_unit`) are both เปลี่ยนรถ, so the timeline article can't tell them apart in Thai. A different word for one of them?
6. **Archive** (Fable, PR 125): the More actions entry (`OrderPage.more.archive`) is เก็บเข้าคลัง, while the dialog (`OrderActions.step.archive`, เก็บคำสั่งซื้อถาวร / เก็บถาวร) and the refusals (`OrderActions.refusal.order_archived`, `not_archived`) say เก็บถาวร. Which one?
7. **"Paid by" for a refund** (Fable, PR 125): the refund dialog reuses `OrderActions.money.method`, ชำระโดย, as the label for how the money is given back. For a refund it reads as if the customer pays. A separate label for refunds (such as คืนเงินโดย) would need a new key; say if you want one.

Questions 1 (ตัดเครดิตทิ้ง or ตัดจำหน่าย) and 4 (ออเดอร์ in the articles, คำสั่งซื้อ in the error messages) were also raised by Fable's check of PR 125.

## Charge rules plan: proposed lines, not in `th.json` yet (5 Dec 2026)

From `docs/platform/charge-rules-plan.md` §3.3. **Draft 3 (6 Dec 2026)** changed `graceHelp` (the grace runs from the booked return time, Mark's decision A), and **draft 4** changed it again (on a booking by the day the grace also applies each time a new day would start, decision F; draft 5 says "once a rental is charged by the day", since an hourly booking that runs past 24 hours gets it too, decision G) and added `OrderChanges.return.zeroIsWaiver` (decision E) and `OrderChanges.return.discountKept` (decision B). **Draft 6** added `OrderChanges.return.freeBookingCarried` and `OrderView.history.lateFreeBooking` (a booking made free by a 100% price change stays free when returned late, decision H). **Nothing here is built yet**: these are the proposed lines for the Charge rules card (Settings › Pricing and tax), the order page's late-hours wording and the Moto Mangos no-show wait (plan Q3, decided by Mark 5 Dec 2026). They go into `th.json` in charge-rules stage CR4; please check them now so the build uses the corrected text. Words kept from earlier lines: เวลาผ่อนผัน (grace), รับรถ / คืนรถ (pickup / return), เกินกำหนด (overdue), สินค้า (product). The grace field moves from Settings › Orders to this card, so `Settings.orders.times.grace` and `graceHelp` are replaced by the two grace lines below, and the no-show wait takes their place in Settings › Orders.

**Questions for Korn:**

1. "Count days by: 24-hour periods / Calendar days" is นับวันเช่าแบบ: ทุก 24 ชั่วโมง / ตามวันปฏิทิน. Is ตามวันปฏิทิน how a Thai rental shop would say "calendar days", or is นับตามวันที่ clearer?
2. "Charge late returns by the hour" is คิดค่าคืนรถช้าเป็นรายชั่วโมง. Does ค่าคืนรถช้า read as the late charge (not a fine)? The order page already uses ค่าปรับคืนช้า in `Settings.orders.times.graceHelp`; should we keep ค่าปรับ or move to ค่าเช่าเพิ่ม?

| Key | English | Thai |
| --- | --- | --- |
| `Settings.pricing.chargeRules.title` | Charge rules | กฎการคิดค่าเช่า |
| `Settings.pricing.chargeRules.intro` | How the time a vehicle is out turns into days to pay for. New bookings use these rules; a booking already made keeps the rules it was made with. | กำหนดว่าเวลาที่รถออกไปคิดเป็นค่าเช่ากี่วัน การจองใหม่ใช้กฎเหล่านี้ ส่วนการจองที่ทำไว้แล้วยังใช้กฎเดิมตอนที่จอง |
| `Settings.pricing.chargeRules.dayCounting` | Count days by | นับวันเช่าแบบ |
| `Settings.pricing.chargeRules.periods24h` | 24-hour periods | ทุก 24 ชั่วโมง |
| `Settings.pricing.chargeRules.periods24hHelp` | Every started 24 hours from pickup is a day. Mon 10:00 to Tue 10:00 is 1 day; to Tue 10:30 is 2 days. | ทุก 24 ชั่วโมงที่เริ่มนับจากเวลารับรถคิดเป็น 1 วัน จันทร์ 10:00 ถึงอังคาร 10:00 คือ 1 วัน ถึงอังคาร 10:30 คือ 2 วัน |
| `Settings.pricing.chargeRules.calendarDays` | Calendar days | ตามวันปฏิทิน |
| `Settings.pricing.chargeRules.calendarDaysHelp` | The pickup day and the return day each count, whatever the time. Mon 18:00 to Tue 09:00 is 2 days. | วันรับรถและวันคืนรถนับเป็นวันละ 1 วัน ไม่ว่าจะเป็นเวลาใด จันทร์ 18:00 ถึงอังคาร 09:00 คือ 2 วัน |
| `Settings.pricing.chargeRules.grace` | Grace time on returns (minutes) | เวลาผ่อนผันเมื่อคืนรถ (นาที) |
| `Settings.pricing.chargeRules.graceHelp` | A vehicle back within this time after its booked return time pays nothing more. Once a rental is charged by the day, the same grace applies each time a new day would start: that time on later days, or midnight if you count calendar days. Past the grace, the late time counts from when that day started. 0 means no grace time. The overdue alert waits for it too. 0 to 1,440. | รถที่คืนภายในเวลานี้หลังเวลาคืนที่จองไว้ ไม่มีค่าใช้จ่ายเพิ่ม เมื่อการเช่าคิดเป็นรายวัน เวลาผ่อนผันนี้ใช้ทุกครั้งที่จะเริ่มวันใหม่ด้วย คือเวลาเดียวกันของวันถัดไป หรือเที่ยงคืนหากนับตามวันปฏิทิน หากเกินเวลาผ่อนผัน จะคิดเวลาที่คืนช้าตั้งแต่เวลาที่วันนั้นเริ่ม 0 คือไม่มีเวลาผ่อนผัน การแจ้งเตือนเกินกำหนดจะรอเวลานี้ด้วย 0 ถึง 1,440 |
| `Settings.pricing.chargeRules.lateHourly` | Charge late returns by the hour | คิดค่าคืนรถช้าเป็นรายชั่วโมง |
| `Settings.pricing.chargeRules.lateHourlyHelp` | The last part of a day a vehicle is late is charged at the product’s hourly price, never more than the price of that full day. | ส่วนสุดท้ายที่คืนช้าไม่ถึงวันคิดตามราคารายชั่วโมงของสินค้า แต่ไม่เกินราคาของวันนั้นทั้งวัน |
| `Settings.pricing.chargeRules.lateHourlyNoPrice` | {count, plural, one {# product has no hourly price, so a late return of it is charged the full day.} other {# products have no hourly price, so a late return of them is charged the full day.}} | {count, plural, other {สินค้า # รายการไม่มีราคารายชั่วโมง จึงคิดเต็มวันเมื่อคืนช้า}} |
| `Settings.pricing.chargeRules.lateHourlyShortBookings` | An hourly price also prices bookings shorter than a day by the hour. | ราคารายชั่วโมงจะใช้คิดการจองที่สั้นกว่า 1 วันเป็นรายชั่วโมงด้วย |
| `Settings.pricing.chargeRules.example` | Example at {day}/day and {hour}/hour, picked up Mon 10:00, due back Wed 10:00, returned Wed 13:00: {total} | ตัวอย่างที่ {day}/วัน และ {hour}/ชั่วโมง รับรถจันทร์ 10:00 กำหนดคืนพุธ 10:00 คืนจริงพุธ 13:00: {total} |
| `Settings.pricing.chargeRules.history.dayCounting` | {who} set day counting to {value} | {who} ตั้งการนับวันเช่าเป็น {value} |
| `Settings.pricing.chargeRules.history.grace` | {who} set the grace time on returns to {minutes} minutes | {who} ตั้งเวลาผ่อนผันเมื่อคืนรถเป็น {minutes} นาที |
| `Settings.pricing.chargeRules.history.lateHourlyOn` | {who} turned on hourly charging for late returns | {who} เปิดการคิดค่าคืนรถช้าเป็นรายชั่วโมง |
| `Settings.pricing.chargeRules.history.lateHourlyOff` | {who} turned off hourly charging for late returns | {who} ปิดการคิดค่าคืนรถช้าเป็นรายชั่วโมง |
| `OrderChanges.return.lateHours` | Late {hours, plural, one {# hour} other {# hours}} at {hourly}/hour | คืนช้า {hours, plural, other {# ชั่วโมง}} ชั่วโมงละ {hourly} |
| `OrderChanges.return.lateHoursCapped` | Late {hours, plural, one {# hour} other {# hours}}, charged as one day ({amount}) | คืนช้า {hours, plural, other {# ชั่วโมง}} คิดเป็น 1 วัน ({amount}) |
| `OrderChanges.return.withinGrace` | Within the grace time: no late charge. | ยังอยู่ในเวลาผ่อนผัน: ไม่มีค่าคืนรถช้า |
| `OrderChanges.return.zeroIsWaiver` | A late charge of {zero} is recorded as waived. Give a reason: it is kept in the order’s history. | ค่าคืนรถช้า {zero} จะบันทึกเป็นการยกเว้น กรุณาระบุเหตุผล ซึ่งจะเก็บไว้ในประวัติของออเดอร์ |
| `OrderChanges.return.discountKept` | Includes the booking’s discount ({percent}% off), as on an extension | รวมส่วนลดของการจองแล้ว (ลด {percent}%) เหมือนการต่อเวลาเช่า |
| `OrderChanges.return.freeBookingCarried` | No late charge: the booking was free, so the late time is free too. | ไม่มีค่าคืนรถช้า: การจองนี้ไม่มีค่าใช้จ่าย เวลาที่คืนช้าจึงไม่มีค่าใช้จ่ายด้วย |
| `OrderView.history.lateFreeBooking` | {who} recorded the return late with no late charge, carried from the free booking | {who} บันทึกการคืนรถช้าโดยไม่มีค่าคืนรถช้า ตามการจองที่ไม่มีค่าใช้จ่าย |
| `OrderView.chargeRules` | Charged by {rule}{grace, select, 0 {} other {, {grace} min grace time}}{hourly, select, true {, late hours by the hour} other {}} | คิดค่าเช่า{rule}{grace, select, 0 {} other {, ผ่อนผัน {grace} นาที}}{hourly, select, true {, คืนช้าคิดรายชั่วโมง} other {}} |
| `Settings.orders.times.noShowWait` | Wait before a Moto Mangos no-show (minutes) | เวลารอก่อนบันทึกว่าลูกค้า Moto Mangos ไม่มารับรถ (นาที) |
| `Settings.orders.times.noShowWaitHelp` | A Moto Mangos booking can be marked a no-show only once this time has passed after its pickup time. 0 to 1,440. | การจองจาก Moto Mangos จะบันทึกว่าไม่มารับรถได้ก็ต่อเมื่อเลยเวลารับรถไปแล้วเท่านี้ 0 ถึง 1,440 |

## Charge rules CR3: the callers (7 Dec 2026)

Ten strings (seven, plus three from the review below). Seven strings in `en.json` and `th.json`. Two are from the plan's proposed lines above, used as written there (`OrderChanges.return.zeroIsWaiver`, `OrderChanges.return.freeBookingCarried`), so the lines above are now in `th.json` too. The other five are new: the late-charge amount box on the Return and Edit return time dialogs, and two refusals. Words kept: ค่าคืนรถช้า (late charge), ยกเว้น (waive).

| Key | English | Thai |
| --- | --- | --- |
| `OrderChanges.return.freeBookingCarried` | No late charge: the booking was free, so the late time is free too. | ไม่มีค่าคืนรถช้า: การจองนี้ไม่มีค่าใช้จ่าย เวลาที่คืนช้าจึงไม่มีค่าใช้จ่ายด้วย |
| `OrderChanges.return.zeroIsWaiver` | A late charge of {zero} is recorded as waived. Give a reason: it is kept in the order’s history. | ค่าคืนรถช้า {zero} จะบันทึกเป็นการยกเว้น กรุณาระบุเหตุผล ซึ่งจะเก็บไว้ในประวัติของออเดอร์ |
| `OrderChanges.return.change` | Change the late charge | เปลี่ยนค่าคืนรถช้า |
| `OrderChanges.return.changeAmount` | New late charge | ค่าคืนรถช้าใหม่ |
| `OrderChanges.return.changeReason` | Why it is changed | เหตุผลที่เปลี่ยน |
| `OrderActions.refusal.charge_rules_changed` | The shop's charge settings changed while this was being priced. Nothing was saved: try again to price it by the new settings. | การตั้งค่าการคิดค่าเช่าของร้านเปลี่ยนไประหว่างคำนวณราคา ยังไม่มีการบันทึก ลองอีกครั้งเพื่อคำนวณตามการตั้งค่าใหม่ |
| `OrderActions.refusal.waive_reason_needed` | A late charge of 0 takes the charge away: type a reason. | ค่าคืนรถช้า 0 คือการยกเว้นค่าปรับ กรุณาระบุเหตุผล |

### Review fixes (B1, 7 Dec 2026)

Three more, shown only where the shop adds VAT on top (`tax_inclusive` false): the typed late charge is before VAT, as the late charge on screen is. Word kept: VAT (as on the Pricing tab).

| Key | English | Thai |
| --- | --- | --- |
| `OrderChanges.return.lateBeforeTax` | Late charge before VAT | ค่าคืนรถช้าก่อน VAT |
| `OrderChanges.return.changeAmountBeforeTax` | New late charge, before VAT | ค่าคืนรถช้าใหม่ ก่อน VAT |
| `OrderChanges.return.withTax` | {amount} before VAT comes to {total} with VAT. | {amount} ก่อน VAT รวม VAT แล้วเป็น {total} |

## Charge rules CR3b: Change late charge (7 Dec 2026)

Twelve strings in `en.json` and `th.json`, for the order page's "Change late charge" (a returned late rental's late charge, at the same return time; issue 151). Words kept from CR3: ค่าคืนรถช้า (late charge), VAT.

| Key | English | Thai |
| --- | --- | --- |
| `OrderPage.rentalAction.change_late_charge` | Change late charge | เปลี่ยนค่าคืนรถช้า |
| `OrderActions.history.event.change_late_charge` | Late charge changed | เปลี่ยนค่าคืนรถช้าแล้ว |
| `OrderActions.refusal.no_late_charge_to_change` | The late time on this return comes to 0: there is no late charge to change. | เวลาที่คืนช้าของการคืนรถนี้คิดเป็น 0 ไม่มีค่าคืนรถช้าให้เปลี่ยน |
| `OrderChanges.changeLate.title` | Change the late charge of {name} | เปลี่ยนค่าคืนรถช้าของ {name} |
| `OrderChanges.changeLate.timeStays` | The recorded return time stays as it is. | เวลาคืนรถที่บันทึกไว้ไม่เปลี่ยน |
| `OrderChanges.changeLate.current` | Late charge now | ค่าคืนรถช้าตอนนี้ |
| `OrderChanges.changeLate.max` | The most it can be | สูงสุดที่ตั้งได้ |
| `OrderChanges.changeLate.maxBeforeTax` | The most it can be, before VAT | สูงสุดที่ตั้งได้ ก่อน VAT |
| `OrderChanges.changeLate.reason` | Why it is changed (optional) | เหตุผลที่เปลี่ยน (ไม่บังคับ) |
| `OrderChanges.changeLate.waiveOnly` | You can waive this late charge, but not change its amount. | คุณยกเว้นค่าคืนรถช้านี้ได้ แต่เปลี่ยนจำนวนเงินไม่ได้ |
| `OrderChanges.changeLate.notAllowed` | The shop's staff permissions don't allow changing a late charge. | สิทธิ์พนักงานของร้านไม่อนุญาตให้เปลี่ยนค่าคืนรถช้า |
| `OrderChanges.changeLate.confirm` | Save the late charge | บันทึกค่าคืนรถช้า |

## Charge rules CR4: the screens (8 Dec 2026)

The plan's proposed lines above are now in `th.json`, as written there (`OrderChanges.return.discountKept` since issue 163; its row above stays for Korn's check), except one: `OrderView.history.lateFreeBooking` became `OrderActions.history.returnedLateFreeBooking` below, without `{who}`, because the History card already shows who did it under each line. `OrderView.chargeRules` is built as `OrderPage.chargeRules.line`, with the same words. `Settings.orders.times.grace` and `graceHelp` are gone (the grace moved to the Charge rules card). Words kept: เวลาผ่อนผัน (grace), ค่าคืนรถช้า (late charge), เวลารอ (wait), ไม่มารับรถ (no-show), ออเดอร์ (order).

**New or changed in CR4, not in the plan's lines:**

| Key | English | Thai |
| --- | --- | --- |
| `Settings.pricing.chargeRules.newOrdersOnly` | A change applies to new orders only. Each order keeps the rules it was made with, and its later charges, extensions and late returns are priced by them. | การเปลี่ยนแปลงมีผลกับออเดอร์ใหม่เท่านั้น ออเดอร์แต่ละรายการใช้กฎตอนที่สร้าง และค่าเช่าภายหลัง การต่อเวลา และการคืนรถช้าจะคิดตามกฎนั้น |
| `Settings.pricing.chargeRules.save` | Save charge rules | บันทึกกฎการคิดค่าเช่า |
| `Settings.pricing.chargeRules.errors.grace` | Enter whole minutes from 0 to 1,440. | กรุณาใส่จำนวนนาทีเต็ม 0 ถึง 1,440 |
| `Settings.pricing.chargeRules.errors.dayCounting` | Choose how days are counted. | กรุณาเลือกวิธีนับวันเช่า |
| `Settings.pricing.chargeRules.errors.ownerOrManager` | Only an owner or a manager can change the charge rules. | เฉพาะเจ้าของหรือผู้จัดการเท่านั้นที่เปลี่ยนกฎการคิดค่าเช่าได้ |
| `Settings.pricing.chargeRules.errors.tryAgain` | Someone else is saving at the same moment. Nothing was saved: try again. | มีผู้อื่นกำลังบันทึกในเวลาเดียวกัน ยังไม่ได้บันทึก กรุณาลองอีกครั้ง |
| `Settings.pricing.chargeRules.errors.saveFailed` | Could not save. Nothing was changed: try again. | บันทึกไม่สำเร็จ ไม่มีการเปลี่ยนแปลง กรุณาลองอีกครั้ง |
| `Settings.pricing.chargeRules.history.title` | Recent changes | การเปลี่ยนแปลงล่าสุด |
| `Settings.pricing.chargeRules.history.system` | The system | ระบบ |
| `Settings.pricing.chargeRules.history.formerMember` | Someone no longer in the team | ผู้ที่ไม่ได้อยู่ในทีมแล้ว |
| `Settings.orders.errors.noShowWait` | Enter whole minutes from 0 to 1,440. | กรุณาใส่จำนวนนาทีเต็ม 0 ถึง 1,440 |
| `OrderPage.chargeRules.periods_24h` | 24-hour periods | ทุก 24 ชั่วโมง |
| `OrderPage.chargeRules.calendar_days` | calendar days | ตามวันปฏิทิน |
| `OrderPage.cancel.noShowFrom` (changed: "grace" is now "wait") | On a Moto Mangos order a no-show can be marked from {time}: the pickup time plus {minutes} minutes' wait. | ออเดอร์จาก Moto Mangos เลือก “ลูกค้าไม่มา” ได้ตั้งแต่ {time}: เวลารับรถบวกเวลารอ {minutes} นาที |
| `OrderPage.cancel.noShowNow` (changed: "grace" is now "wait") | The pickup time and the no-show wait have passed. | เลยเวลารับรถและเวลารอแล้ว |
| `OrderActions.history.returnedLateFreeBooking` | Returned late, no late charge: carried from the free booking | คืนรถช้า ไม่มีค่าคืนรถช้า ตามการจองที่ไม่มีค่าใช้จ่าย |
| `OrderActions.history.returnedLateWaived` | Returned late, late charge waived | คืนรถช้า ยกเว้นค่าคืนรถช้า |
| `Emails.overdueStaff.since` (changed: the order's grace, not the shop's) | Late since {overdueAt} (the end plus the order's grace time): {days, plural, one {# day} other {# days}}. | เกินกำหนดตั้งแต่ {overdueAt} (เวลาสิ้นสุดบวกเวลาผ่อนผันของออเดอร์): {days, plural, other {# วัน}} |

**Question for Korn:** the rule line on the order page joins its parts with commas: คิดค่าเช่าตามวันปฏิทิน, ผ่อนผัน 30 นาที, คืนช้าคิดรายชั่วโมง. Does that read naturally, or should the parts be joined with spaces, as Thai usually does?

## Issue 152: a swap exactly at a period's start (10 Dec 2026)

One refusal in `en.json` and `th.json`, for Swap on the order page when the swap time is exactly the start of a billed period (a long rental's next month). Words kept: เปลี่ยนรถ (swap), รอบเช่า (rental period, as in `remainder`: ส่วนที่เหลือของรอบเช่า).

| Key | English | Thai |
| --- | --- | --- |
| `OrderActions.refusal.swap_at_period_start` | This time is the start of a new rental period. Set the swap time at least one minute later. | เวลานี้เป็นเวลาเริ่มรอบเช่าใหม่ กรุณาตั้งเวลาเปลี่ยนรถให้ช้าลงอย่างน้อยหนึ่งนาที |

## Neon step 4.7: email-change and verification links (12 Dec 2026)

One message on the sign-in page of both apps, shown when an email-change link (rule 1) or a LINE or Google user's verification link (rule 2) is opened anywhere but on the device signed in to that account, and (since Fable's review of 93aeb59) when any email link's token has run out, been altered or is missing. Reworded then, in en and th; the other eight Moto Mangos languages still carry the first wording (rule 1 only). It is in `apps/platform/messages/th.json` and `apps/marketplace/messages/th.json`, under the same key. Claude's translation: for Korn's check. Doesn't block merge.

| Key | English | Thai |
| --- | --- | --- |
| `Login.errorEmailChange` (platform) | That email link can't be used. It may have run out or been changed, or it works only on the device signed in to the account it is for. Open it there, or ask for a new link. | ใช้ลิงก์อีเมลนี้ไม่ได้ ลิงก์อาจหมดอายุหรือถูกแก้ไข หรือใช้ได้เฉพาะบนอุปกรณ์ที่ลงชื่อเข้าใช้บัญชีของลิงก์นั้นไว้ เปิดลิงก์บนอุปกรณ์นั้น หรือขอลิงก์ใหม่ |
| `Login.errorEmailChange` (Moto Mangos) | That email link can't be used. It may have run out or been changed, or it works only on the device signed in to the account it is for. Open it there, or ask for a new link. | ใช้ลิงก์อีเมลนี้ไม่ได้ ลิงก์อาจหมดอายุหรือถูกแก้ไข หรือใช้ได้เฉพาะบนอุปกรณ์ที่ลงชื่อเข้าใช้บัญชีของลิงก์นั้นไว้ เปิดลิงก์บนอุปกรณ์นั้น หรือขอลิงก์ใหม่ |

## Neon step 5.6: the platform-admin Data API checks page (12 Dec 2026)

The page `/admin/checks`, seen by Mango Works staff only (platform admins), not by shops. Words kept in English: Data API, Neon, Better Auth, service role (names of systems). `someFailed` is a plural, as other counts in `th.json` are.

| Key | English | Thai |
| --- | --- | --- |
| `AdminChecks.title` | Data API checks | ตรวจสอบ Data API |
| `AdminChecks.intro` | Runs the checks that are safe on live against this site's Data API, from this site's own server. Nothing is written. | รันการตรวจสอบที่ปลอดภัยบนระบบจริงกับ Data API ของเว็บไซต์นี้ จากเซิร์ฟเวอร์ของเว็บไซต์นี้เอง ไม่มีการเขียนข้อมูลใด ๆ |
| `AdminChecks.kid` | This site signs with the key <code>{kid}</code>. | เว็บไซต์นี้ลงนามด้วยคีย์ <code>{kid}</code> |
| `AdminChecks.noKey` | This site has no signing key. | เว็บไซต์นี้ไม่มีคีย์สำหรับลงนาม |
| `AdminChecks.switchOff` | The Neon data path is off on this site (the sign-in switch is not Better Auth), so there is nothing to check. | เส้นทางข้อมูล Neon ปิดอยู่บนเว็บไซต์นี้ (สวิตช์การเข้าสู่ระบบไม่ใช่ Better Auth) จึงไม่มีอะไรให้ตรวจสอบ |
| `AdminChecks.run` | Run the checks | รันการตรวจสอบ |
| `AdminChecks.running` | Running… | กำลังรัน… |
| `AdminChecks.pass` | Pass | ผ่าน |
| `AdminChecks.fail` | Fail | ไม่ผ่าน |
| `AdminChecks.allPassed` | All {count} checks passed. | ผ่านการตรวจสอบทั้ง {count} รายการ |
| `AdminChecks.someFailed` | {count, plural, one {One check failed.} other {# checks failed.}} | {count, plural, other {ไม่ผ่าน # รายการ}} |
| `AdminChecks.notRun` | Nothing was run: the Neon data path is off on this site. | ไม่ได้รันอะไร: เส้นทางข้อมูล Neon ปิดอยู่บนเว็บไซต์นี้ |
| `AdminChecks.checks.no_token` | A call with no token is refused (401) | การเรียกที่ไม่มีโทเคนถูกปฏิเสธ (401) |
| `AdminChecks.checks.anon_read` | A signed-out read of a public table works | การอ่านตารางสาธารณะโดยไม่เข้าสู่ระบบทำงานได้ |
| `AdminChecks.checks.timeout_anon` | The statement timeout is 8 s for a signed-out call | เวลาจำกัดของคำสั่งคือ 8 วินาที สำหรับการเรียกที่ไม่ได้เข้าสู่ระบบ |
| `AdminChecks.checks.timeout_authenticated` | The statement timeout is 8 s for a signed-in call | เวลาจำกัดของคำสั่งคือ 8 วินาที สำหรับการเรียกที่เข้าสู่ระบบแล้ว |
| `AdminChecks.checks.timeout_service_role` | The statement timeout is 8 s for the service role | เวลาจำกัดของคำสั่งคือ 8 วินาที สำหรับ service role |
| `AdminChecks.checks.price_writer_refused` | A price-writing function called with your own token is refused (42501) | ฟังก์ชันที่เขียนราคาซึ่งเรียกด้วยโทเคนของคุณเองถูกปฏิเสธ (42501) |

## Issues 174 and 175: a swap on the last charged day (13 Dec 2026)

Three lines in `apps/platform/messages/en.json` and `th.json`, in the Swap dialog on the order page, shown only when the swap falls on the rental's last charged day (nothing left to charge, so the swap costs ฿0 now): a note, and what a later day of the vehicle (Extend, or a day late) costs under each option. `{option}` is one of the existing option names (`OrderChanges.swap.options.*`, e.g. ส่วนที่เหลือของรอบเช่า), `{amount}` a price. Issue 175 added no words. Words kept: เปลี่ยนรถ (swap), ขยายเวลา (Extend), คืนช้า (late return). Claude's translation: for Korn's check. Doesn't block merge.

| Key | English | Thai |
| --- | --- | --- |
| `OrderChanges.swap.lastChargedDay` | Nothing is left to charge on this rental: the swap costs nothing now, whichever option you choose. The option sets what later days cost. | การเช่านี้ไม่มีส่วนที่ต้องเรียกเก็บเพิ่มแล้ว: การเปลี่ยนรถตอนนี้ไม่มีค่าใช้จ่าย ไม่ว่าจะเลือกวิธีใด วิธีที่เลือกจะกำหนดราคาของวันถัดไป |
| `OrderChanges.swap.laterDays` | A later day for the vehicle (Extend, or a day late): | ค่ารถสำหรับวันถัดไป (ขยายเวลา หรือคืนช้า 1 วัน): |
| `OrderChanges.swap.laterDay` | {option}: {amount} a day | {option}: วันละ {amount} |

## Issue 137: credits after chained re-prices (14 Dec 2026)

Two lines in `apps/platform/messages/en.json` and `th.json`, on the order page (Mark, 14 Dec 2026). The Credits row in the totals now counts credits from re-prices too (date changes, coupon changes, a late charge changed), not only swaps and returns, and nets in the lines that take an earlier credit back; it replaces the old `OrderPage.totals.credits` above. `creditReversed` names such a line (it charges back a credit an earlier change gave). Words kept: เครดิต (credit on an order), ออเดอร์ (order, as elsewhere under `OrderPage`). Claude's translation: for Korn's check. Doesn't block merge.

| Key | English | Thai |
| --- | --- | --- |
| `OrderPage.totals.credits` | Credits from order changes | เครดิตจากการแก้ไขออเดอร์ |
| `OrderPage.lines.creditReversed` | Credit reversed | กลับรายการเครดิต (alternative: ยกเลิกเครดิตเดิม, "earlier credit cancelled") |

## Issue 133: an order edit priced under another status (14 Dec 2026)

One line in `apps/platform/messages/en.json` and `th.json` (Mark, 14 Dec 2026), shown in the Change dates and Coupon dialogs on the order page, and after Cancel on a rental, when the order was reserved, held or put back to a draft between the price shown and Confirm (a draft is priced again whole, a booked or held order keeps its discounts, so the price differs). The dialog shows the new price under it. Words kept: จอง (reserve), กันรถ (hold), แบบร่าง (draft), as elsewhere under `OrderActions`. Claude's translation: for Korn's check. Doesn't block merge.

| Key | English | Thai |
| --- | --- | --- |
| `OrderActions.refusal.status_changed` | This order was reserved, held or put back to a draft since it was priced, so its price is worked out differently now. Nothing was saved: check the new price and confirm again. | คำสั่งซื้อนี้ถูกจอง กันรถ หรือกลับเป็นแบบร่างหลังจากคำนวณราคา จึงคิดราคาต่างไปจากเดิม ยังไม่มีการบันทึก โปรดตรวจสอบราคาใหม่แล้วยืนยันอีกครั้ง |

## Issue 233: run-out hold and changed-status words (14 Dec 2026)

Lines in `apps/platform/messages/en.json` and `th.json`, shown on the order page and its dialogs when an action is refused. `not_booked` and `hold_expired` are changed; the other five are new: which one shows depends on the action (Cancel on a rental, Coupon) and on whether the order was booked online (the booking page, Moto Mangos or the API), where a run-out hold cancels the order instead of making it a draft. Words kept: กันรถ (hold), จอง (reserve), แบบร่าง (draft), คูปอง (coupon), as elsewhere under `OrderActions`. Claude's translation: for Korn's check. Doesn't block merge.

| Key | English | Thai |
| --- | --- | --- |
| `OrderActions.refusal.not_booked` | The order isn't booked (its hold may have run out), so this wasn't done. | คำสั่งซื้อนี้ไม่ได้อยู่ในสถานะจองแล้ว (การกันรถอาจหมดเวลา) จึงไม่ได้ดำเนินการ |
| `OrderActions.refusal.hold_expired` | The hold ran out, so this wasn't done. The order is a draft now: hold or reserve it again. | การกันรถหมดเวลาแล้ว จึงไม่ได้ดำเนินการ คำสั่งซื้อกลับเป็นแบบร่าง โปรดกันรถหรือจองอีกครั้ง |
| `OrderActions.refusal.hold_expired_online` | The hold ran out, so this wasn't done. The order was canceled as expired. | การกันรถหมดเวลาแล้ว จึงไม่ได้ดำเนินการ คำสั่งซื้อถูกยกเลิกเพราะหมดเวลา |
| `OrderActions.refusal.hold_expired_cancel` | The hold ran out, so nothing was canceled. The order is a draft now: cancel again if you still want to. | การกันรถหมดเวลาแล้ว จึงไม่ได้ยกเลิกรายการใด คำสั่งซื้อกลับเป็นแบบร่าง หากยังต้องการยกเลิก โปรดกดยกเลิกอีกครั้ง |
| `OrderActions.refusal.hold_expired_cancel_online` | The hold ran out, and the whole order was canceled as expired. There is nothing left to cancel. | การกันรถหมดเวลาแล้ว คำสั่งซื้อทั้งหมดถูกยกเลิกเพราะหมดเวลา ไม่มีรายการเหลือให้ยกเลิก |
| `OrderActions.refusal.hold_expired_coupon` | The hold ran out, so the coupon wasn't changed. The order is a draft now. | การกันรถหมดเวลาแล้ว จึงไม่ได้เปลี่ยนคูปอง คำสั่งซื้อกลับเป็นแบบร่าง |
| `OrderActions.refusal.status_changed_cancel` | The order's status changed (its hold may have run out), so nothing was canceled. Check the order, then cancel again. | สถานะของคำสั่งซื้อเปลี่ยนไป (การกันรถอาจหมดเวลา) จึงไม่ได้ยกเลิกรายการใด โปรดตรวจสอบคำสั่งซื้อแล้วกดยกเลิกอีกครั้ง |

## Issue 230: an order edit priced again at another figure (14 Dec 2026)

One line in `apps/platform/messages/en.json` and `th.json` (Mark, 14 Dec 2026), shown in the Change dates and Coupon dialogs on the order page when Confirm would price the edit at another figure than the preview showed (a price, a season, a coupon or a setting changed meanwhile). Nothing is saved; the dialog shows the new price under it. Words kept: ราคา (price), ฤดูกาล (season), คูปอง (coupon), as elsewhere under `OrderActions`. Claude's translation: for Korn's check. Doesn't block merge.

| Key | English | Thai |
| --- | --- | --- |
| `OrderActions.refusal.total_changed` | The price changed after it was shown: a price, season, coupon or setting changed meanwhile. Nothing was saved: check the new price and confirm again. | ราคาเปลี่ยนไปหลังจากที่แสดง เนื่องจากมีการเปลี่ยนราคา ฤดูกาล คูปอง หรือการตั้งค่าในระหว่างนั้น ยังไม่มีการบันทึก โปรดตรวจสอบราคาใหม่แล้วยืนยันอีกครั้ง |

## Issues 130 and 131: a refund above the credit, and a credit changed meanwhile (15 Dec 2026)

Three lines in `apps/platform/messages/en.json` and `th.json` (Mark, 15 Dec 2026). The first two are in the Refund credit dialog on the order page when the amount is above the order's credit (the rest is taken off what was paid, so it is owed again): the warning, then the button of the second, explicit confirm. The third is shown under the order's header when the credit went down after the dialog was opened, so the refund would make more owed again than the dialog said, and nothing was refunded. ยอดค้างชำระ follows the existing lines `OrderActions.refusal.open_balance` and `overpayment`.

| Key | English | Thai |
| --- | --- | --- |
| `OrderActions.money.refundOwedWarning` | This makes {amount} owed again. | การคืนเงินนี้ทำให้มียอดค้างชำระอีก {amount} |
| `OrderActions.money.refundOwedConfirm` | Refund and make {amount} owed again | คืนเงินและให้มียอดค้างชำระอีก {amount} |
| `OrderActions.refusal.credit_changed` | What is paid too much changed after the refund window was opened: this refund would now make {owed} owed again. Nothing was refunded: open Refund again and check the amount. | ยอดชำระเกินเปลี่ยนไปหลังจากเปิดหน้าต่างคืนเงิน การคืนเงินนี้จะทำให้มียอดค้างชำระอีก {owed} ยังไม่มีการคืนเงิน โปรดเปิดการคืนเงินอีกครั้งและตรวจสอบจำนวนเงิน |

## Issue 153: New order's "Price again" (15 Dec 2026)

One line in `apps/platform/messages/en.json` and `th.json` (Mark, 15 Dec 2026, D5), a button on New order shown when the price of the order being made got no answer (the connection dropped or something broke on the way). It prices the same order again; Reserve, Hold and Save as draft wait for that price. Words kept: คำนวณราคา (work out the price), as `OrderActions.refusal` uses it (`charges_changed`, `status_changed`). Claude's translation: for Korn's check. Doesn't block merge.

| Key | English | Thai |
| --- | --- | --- |
| `NewOrderForm.priceAgain` | Price again | คำนวณราคาอีกครั้ง |

Issue 245 item 1 (Mark, 15 Dec 2026): the button now also shows after every refusal of the price (a pricing read that timed out, a vehicle with no price yet, …), not only when no answer came. It still only works out the price again and never saves. No words change.

## Issue 234 part 2, rule R-B: Swap, Return and Return early priced at the clock (15 Dec 2026)

Three lines in `apps/platform/messages/en.json` and `th.json` (Mark, 15 Dec 2026). The first is shown in the Return, Return early and Swap dialogs on the order page when Confirm comes more than 30 minutes after the dialog worked out its price: nothing is saved, and a "Price again" button (the existing `NewOrderForm.priceAgain`, คำนวณราคาอีกครั้ง) works it out for now. The Thai line names that button with exactly its own words. The other two are in the order's History under a return or a swap, when the time it was recorded at (the time the dialog priced it) is not the same minute as when Confirm was pressed. Words kept: คืนรถ (return) and เปลี่ยนรถ (swap), as in History's own event names. Claude's translation: for Korn's check. Doesn't block merge.

| Key | English | Thai |
| --- | --- | --- |
| `OrderActions.refusal.stale_price` | This price was worked out more than 30 minutes ago, so it may be out of date. Nothing was saved: press Price again to work it out for now, then confirm. | ราคานี้คำนวณไว้นานกว่า 30 นาทีแล้ว จึงอาจไม่เป็นปัจจุบัน ยังไม่มีการบันทึก โปรดกด "คำนวณราคาอีกครั้ง" เพื่อคำนวณราคา ณ เวลานี้ แล้วยืนยันอีกครั้ง |
| `OrderActions.history.recordedReturn` | Returned at {time}, confirmed at {confirmed} | คืนรถเวลา {time} ยืนยันเวลา {confirmed} |
| `OrderActions.history.recordedSwap` | Swapped at {time}, confirmed at {confirmed} | เปลี่ยนรถเวลา {time} ยืนยันเวลา {confirmed} |

## Issue 127: Thai help articles for the order screens (20 Dec 2026)

**No new or changed strings in `th.json`.** New: 14 Thai help articles (Claude's translations, for Korn's review), each mirroring the English article at the same path under `docs/help/en/`. They quote `th.json` word for word (checked by `apps/platform/tests/help-articles.test.ts`), so a change to a quoted line in `th.json` is made in the article too. Refs #127.

| Article (`docs/help/th/…`) | English original |
| --- | --- |
| `dashboard/today-board.md` | `docs/help/en/dashboard/today-board.md` |
| `shop-settings/order-settings.md` | `docs/help/en/shop-settings/order-settings.md` |
| `orders/create-an-order.md` | `docs/help/en/orders/create-an-order.md` |
| `orders/find-an-order.md` | `docs/help/en/orders/find-an-order.md` |
| `orders/pick-up-a-rental.md` | `docs/help/en/orders/pick-up-a-rental.md` |
| `orders/return-a-rental.md` | `docs/help/en/orders/return-a-rental.md` |
| `orders/return-early.md` | `docs/help/en/orders/return-early.md` |
| `orders/edit-return-time.md` | `docs/help/en/orders/edit-return-time.md` |
| `orders/extend-a-rental.md` | `docs/help/en/orders/extend-a-rental.md` |
| `orders/swap-a-vehicle.md` | `docs/help/en/orders/swap-a-vehicle.md` |
| `orders/change-rental-dates.md` | `docs/help/en/orders/change-rental-dates.md` |
| `orders/cancel-a-rental-or-order.md` | `docs/help/en/orders/cancel-a-rental-or-order.md` |
| `orders/security-deposit.md` | `docs/help/en/orders/security-deposit.md` |
| `orders/undo-archive-and-restore.md` | `docs/help/en/orders/undo-archive-and-restore.md` |

**Questions for Korn, found while writing them** (`th.json` not changed until you answer). Questions 1 to 6 of the stage 12 part B list above (ตัดเครดิตทิ้ง or ตัดจำหน่าย; คืนรถก่อนกำหนด or คืนก่อนกำหนด; ฉบับร่าง or แบบร่าง; ออเดอร์ or คำสั่งซื้อ; เปลี่ยนรถ for both Swap vehicle and Change bike; เก็บเข้าคลัง or เก็บถาวร) apply here too. New ones:

1. **Late charge** has three names: ค่าปรับคืนช้า (Return dialog), ค่าคืนรถช้า (Change the late charge) and ค่าปรับคืนรถช้า (the staff permission). One word?
2. **Upcoming / Next:** ถัดไป is both the Dashboard's Upcoming tab and the order list's pagination Next; the order list's Upcoming filter says กำลังจะมาถึง.
3. **Short / No vehicle yet:** ขาดรถ (order list) and ยังไม่มีรถ (Today board) for the same thing.
4. **Dashboard:** the nav says ภาพรวม; the page title (`Dashboard.title`) says สิ่งที่กำลังจะมาถึง.
5. **Late (tab) / Overdue:** ล่าช้า is the Dashboard tab, เกินกำหนด the flag and filter, รถเกินกำหนดคืน the section.
6. **Hold** (กันไว้ / กันรถไว้ / กันไว้ชั่วคราว) and **Mixed** (หลายสถานะ) are unusual choices; alternatives such as พักไว้.
7. **Place:** สาขา in the order list's filters, สถานที่ on New order.
8. **Extend:** ต่อเวลาเช่า (button), ขยายเวลาเช่า (dialog title), ขยายเวลา (confirm).
9. **Keep a deposit:** the articles say หักเงินมัดจำ for "keep"; th.json's status says ร้านเก็บไว้.
10. **Articles' own phrasing** (not from `th.json`): ทะเบียน (plate), ของแถม (extras), ผ่อนผัน (grace), รายการเช่า (a rental line), ส่วนต่าง (difference), ราคาพิเศษ (special price), and the sentence about a time more than 2 minutes back.
11. **Where a Thai article doesn't exist yet**, the Thai articles link to the English one marked (ภาษาอังกฤษ), or name the screen without a link.

**Thai lines changed in the fix round of 20 Dec 2026** (check them with the rest of the Issue 127 files):

- `orders/create-an-order.md`: the sentence on what is due when an order has more than one charge (เมื่อออเดอร์มีรายการที่ต้องชำระมากกว่าหนึ่งรายการ…), and the note under "สินค้านี้ไม่มีว่างในช่วงวันที่นี้" on overbooking (**อนุญาตให้จองเกิน** and **รถไม่พอ**, from `th.json`).
- `orders/extend-a-rental.md`: one sentence removed (the "held from … to …" message never shows on Extend).
- `orders/security-deposit.md`: a sentence in "Give back or keep": the dialog works on the oldest deposit still holding money, which may not be the row you pressed it from.
- `orders/undo-archive-and-restore.md`: "คำนวณส่วนลดใหม่" instead of the price being worked out again.
- `dashboard/today-board.md`: the **วันนี้** tab line (a vehicle past its return time is under **ล่าช้า**).
- `shop-settings/order-settings.md`: a paragraph and the error line for the required Moto Mangos no-show wait box (เวลารอก่อนบันทึกว่าลูกค้า Moto Mangos ไม่มารับรถ (นาที), from `th.json`).

## Order page display fixes (PRs 334-335, 20 Dec 2026)

Three new or changed lines for Korn's review (issue 333):

| Key | English | Thai |
| --- | --- | --- |
| `OrderPage.chargeName.period` | Rental period | ช่วงเวลาเช่า |
| `OrderChanges.swap.laterPeriods` | {count, plural, one {The later period, priced again} other {The # later periods, priced again}} | {count, plural, other {ช่วงถัดไป # ช่วง (คิดราคาใหม่)}} |
| `OrderActions.history.event.hold` | Held | กันไว้ชั่วคราว |

## Cancel dialogs and their help article (PR 341, 21 Dec 2026)

Refs #331, Refs #336. **Removed:** `OrderPage.cancel.note`, English "What happened", Thai "เกิดอะไรขึ้น" (neither dialog asks for it now). No other `th.json` line changed. The Thai lines below are in `docs/help/th/orders/cancel-a-rental-or-order.md` (Claude's translations, for Korn's review), with the English at the same path under `docs/help/en/`. They quote `th.json` word for word (checked by `apps/platform/tests/help-articles.test.ts`).

| Where | English | Thai |
| --- | --- | --- |
| `summary` (front matter) | Cancel one rental or the whole order before anything is picked up, say who cancelled and why when it is the whole order, and see what happens to money already paid. | ยกเลิกการเช่ารายการเดียวหรือทั้งออเดอร์ก่อนรับรถ ระบุว่าใครยกเลิกและเพราะอะไร (เมื่อยกเลิกทั้งออเดอร์) และดูว่าเงินที่ชำระแล้วจะเป็นอย่างไร |
| Step 2 | The dialog is **Cancel {name}** or **Cancel order #{number}**. | กล่องชื่อ **ยกเลิก {name}** หรือ **ยกเลิกออเดอร์ #{number}** |
| Step 3 (new) | **Cancel rental** asks nothing: read what the dialog says about money and the deposit (below), then press **Cancel rental**. Press **Back** to leave without cancelling. | **ยกเลิกการเช่า** ไม่ถามอะไร อ่านที่กล่องบอกเรื่องเงินและเงินมัดจำ (ด้านล่าง) แล้วกด **ยกเลิกการเช่า** ถ้าไม่ต้องการยกเลิก กด **กลับ** |
| Step 4 (new) | **Cancel order** asks two things. Under **Reason** pick one: | **ยกเลิกออเดอร์** ถามสองอย่าง ที่ **เหตุผล** เลือกหนึ่งข้อ: |
| Step 4, last choice | **Other** | **อื่น ๆ** |
| Paragraph after step 4 (the "จากนั้นที่ ผู้ยกเลิก เลือก ..." paragraph) | Then, under **Cancelled by**, pick **Customer** or **Shop**. Read what the dialog says about money and the deposit (below), then press **Cancel order**. Press **Back** to leave without cancelling. | จากนั้นที่ **ผู้ยกเลิก** เลือก **ลูกค้า** หรือ **ร้าน** อ่านที่กล่องบอกเรื่องเงินและเงินมัดจำ (ด้านล่าง) แล้วกด **ยกเลิกออเดอร์** ถ้าไม่ต้องการยกเลิก กด **กลับ** |
| Closing paragraph | On **Cancel order** both answers (**Reason** and **Cancelled by**) are needed before the button works, and they are recorded on the order. Cancelling one rental records no reason and no one who cancelled: the order's History only shows **Rental canceled**. Neither dialog has a place to write a note. | ที่ **ยกเลิกออเดอร์** ต้องตอบทั้ง **เหตุผล** และ **ผู้ยกเลิก** ปุ่มจึงจะกดได้ และคำตอบจะถูกบันทึกในออเดอร์ ถ้ายกเลิกการเช่ารายการเดียว ระบบไม่บันทึกเหตุผลและไม่บันทึกผู้ยกเลิก **ประวัติ** ของออเดอร์จะแสดงเพียง **ยกเลิกการเช่า** กล่องทั้งสองไม่มีช่องให้เขียนข้อความเพิ่ม |

Removed from the article: the old Thai step "**อื่น ๆ**: พิมพ์ **เกิดอะไรขึ้น** ปุ่มยืนยันจะเป็นสีเทาจนกว่าจะพิมพ์" and the old step 3 (ที่ **ผู้ยกเลิก** เลือก **ลูกค้า** หรือ **ร้าน**).

## Fleet care 3: renewal warnings and the Maintenance search (PR 339, 21 Dec 2026)

Two new lines and two changed ones for Korn's review (`Maintenance.dueLater` was removed). Reuses `Fleet.renewals.expiredAgo`, `dueIn`, `kind.*` and `Dashboard.noRenewals`.

| Key | English | Thai |
| --- | --- | --- |
| `OrderActions.pickUp.warnings.title` | Before handing over | ก่อนส่งมอบรถ |
| `OrderActions.pickUp.warnings.renewalDuring` | {kind} expires during this rental | {kind} หมดอายุระหว่างการเช่านี้ |
| `Maintenance.searchPlaceholder` (changed) | Plate, frame or engine number, or a note | ทะเบียน เลขตัวถัง เลขเครื่องยนต์ หรือบันทึก |
| `Maintenance.searchHelp` (changed) | Type a plate, frame or engine number, or a word from a vehicle's notes, or press the camera button to scan a vehicle's QR sticker. | พิมพ์ทะเบียน เลขตัวถัง เลขเครื่องยนต์ หรือคำในบันทึกของรถ หรือกดปุ่มกล้องเพื่อสแกนสติกเกอร์ QR ของรถ |

## Fleet care 1: the odometer log (PR 342, 21 Dec 2026)

One new line for Korn's review:

| Key | English | Thai |
| --- | --- | --- |
| `FormErrors.odometerLower` | That is lower than the reading on record now ({current} {unit}). Nothing was saved. Reload the page to see the latest. To save a lower reading, type it again and confirm. | ค่านี้ต่ำกว่าเลขไมล์ที่บันทึกไว้ตอนนี้ ({current} {unit}) ยังไม่ได้บันทึกอะไร โหลดหน้านี้ใหม่เพื่อดูข้อมูลล่าสุด หากต้องการบันทึกเลขไมล์ที่ต่ำกว่า ให้กรอกอีกครั้งแล้วยืนยัน |

## Customers: the screens (PR 362, 23 Dec 2026)

Every new or changed line of the pull request in `apps/platform/messages/en.json` and `th.json`. A line used under several keys is listed once. Claude's translations: for Korn's check.

| Key | English | Thai |
| --- | --- | --- |
| `Nav.customers`, `Customers.title`, `Customers.back` | Customers | ลูกค้า |
| `OrderPage.customer.doNotRent`, `NewOrderForm.customer.doNotRent`, `Customers.doNotRent`, `Customers.list.show.do_not_rent` | Do not rent | ห้ามให้เช่า |
| `OrderPage.customer.flagUnread` | “Do not rent” couldn't be read for this customer. Reload the page to try again. | อ่านไม่ได้ว่าลูกค้ารายนี้ถูกตั้งเป็น “ห้ามให้เช่า” หรือไม่ โหลดหน้าใหม่เพื่อลองอีกครั้ง |
| `NewOrderForm.customer.warnOnly` | This is a warning. You can still make the order. | นี่เป็นคำเตือน ยังทำออเดอร์ได้ |
| `NewOrderForm.customer.merged` | This customer was merged into {name}. Use {name}? | ลูกค้ารายนี้ถูกรวมเข้ากับ {name} แล้ว ใช้ {name} แทนหรือไม่ |
| `NewOrderForm.customer.useMerged`, `Customers.duplicates.use` | Use {name} | ใช้ {name} |
| `NewOrderForm.customer.existingHelp` | They may already be a customer. You can still save a new customer. | อาจเป็นลูกค้าที่มีอยู่แล้ว แต่ยังบันทึกเป็นลูกค้าใหม่ได้ |
| `NewOrderForm.customer.existingArchived` | Archived. Bring them back on their profile, then search for them here. | เก็บเข้าคลังแล้ว นำลูกค้ากลับมาได้ที่หน้าโปรไฟล์ แล้วค้นหาที่นี่อีกครั้ง |
| `Customers.add`, `Customers.form.addTitle` | Add customer | เพิ่มลูกค้า |
| `Customers.archived`, `Customers.list.show.archived` | Archived | เก็บเข้าคลังแล้ว |
| `Customers.reload` | Reload | โหลดใหม่ |
| `Customers.tryAgain` | Try again | ลองอีกครั้ง |
| `Customers.openMerged` | Open that customer | เปิดลูกค้ารายนั้น |
| `Customers.notAllowed` | Customers are for owners, managers and staff. Your role can't see this. | หน้าลูกค้าสำหรับเจ้าของ ผู้จัดการ และพนักงานเท่านั้น บทบาทของคุณดูหน้านี้ไม่ได้ |
| `Customers.notAvailable` | Customers is not available yet. It opens after the next system update; orders work as usual. | หน้าลูกค้ายังไม่เปิดใช้งาน จะเปิดหลังการอัปเดตระบบครั้งถัดไป ส่วนออเดอร์ใช้งานได้ตามปกติ |
| `Customers.notFound`, `Customers.refusal.not_found` | This customer isn't in this shop. | ไม่พบลูกค้ารายนี้ในร้านนี้ |
| `Customers.anonymised` | This customer was deleted. | ลูกค้ารายนี้ถูกลบแล้ว |
| `Customers.readFailed` | The customer couldn't be read. Reload the page to try again. | อ่านข้อมูลลูกค้าไม่สำเร็จ โหลดหน้าใหม่เพื่อลองอีกครั้ง |
| `Customers.list.search` | Search customers | ค้นหาลูกค้า |
| `Customers.list.searchHelp` | Name, phone, email or LINE ID | ชื่อ เบอร์โทร อีเมล หรือ LINE ID |
| `Customers.list.filters` | Filters | ตัวกรอง |
| `Customers.list.show.all` | All | ทั้งหมด |
| `Customers.list.tag` | Tag | แท็ก |
| `Customers.list.tagHelp` | The whole tag, as it is written | พิมพ์แท็กเต็มตามที่เขียนไว้ |
| `Customers.list.searching` | Searching… | กำลังค้นหา… |
| `Customers.list.count` | {count, plural, =0 {No customers} one {# customer} other {# customers}} | {count, plural, =0 {ไม่มีลูกค้า} other {ลูกค้า # ราย}} |
| `Customers.list.countMore` | The first {count} customers | ลูกค้า {count} รายแรก |
| `Customers.list.noneYet` | No customers yet. Add the first one. | ยังไม่มีลูกค้า เพิ่มรายแรกได้เลย |
| `Customers.list.noMatch` | No customer matches. | ไม่พบลูกค้าที่ตรงกัน |
| `Customers.list.more` | Load more | โหลดเพิ่ม |
| `Customers.list.loading` | Loading… | กำลังโหลด… |
| `Customers.list.noContact` | No phone or email | ไม่มีเบอร์โทรหรืออีเมล |
| `Customers.list.archivedToo` | Archived customers are shown here too. | แสดงลูกค้าที่เก็บเข้าคลังแล้วด้วย |
| `Customers.field.full_name` | Name | ชื่อ |
| `Customers.field.phone` | Phone | เบอร์โทร |
| `Customers.field.email` | Email | อีเมล |
| `Customers.field.line_id` | LINE ID | LINE ID |
| `Customers.field.nationality` | Nationality | สัญชาติ |
| `Customers.field.language` | Language | ภาษา |
| `Customers.field.local_address` | Local address | ที่พักระหว่างเช่า |
| `Customers.field.notes` | Notes | หมายเหตุ |
| `Customers.field.tags` | Tags | แท็ก |
| `Customers.form.editTitle` | Edit customer | แก้ไขข้อมูลลูกค้า |
| `Customers.form.save` | Save customer | บันทึกลูกค้า |
| `Customers.form.saving` | Saving… | กำลังบันทึก… |
| `Customers.form.cancel` | Cancel | ยกเลิก |
| `Customers.form.notSet` | Not set | ไม่ระบุ |
| `Customers.form.nameHelp` | As on the passport. A second spelling can go in brackets. | ตามหนังสือเดินทาง ใส่ชื่ออีกแบบในวงเล็บได้ |
| `Customers.form.phoneHelp` | With the country code, for example +66 81 234 5678 | ใส่รหัสประเทศด้วย เช่น +66 81 234 5678 |
| `Customers.form.addressHelp` | Hotel and room, or where they stay while renting | โรงแรมและเลขห้อง หรือที่พักระหว่างเช่า |
| `Customers.form.notesHelp` | Don't type phone or document numbers here; use the fields. | อย่าพิมพ์เบอร์โทรหรือเลขเอกสารที่นี่ ให้ใช้ช่องที่มีไว้ |
| `Customers.form.tagsHelp` | Up to 20 tags of 40 characters. Press Enter to add one. | สูงสุด 20 แท็ก แท็กละไม่เกิน 40 ตัวอักษร กด Enter เพื่อเพิ่ม |
| `Customers.form.addTag` | Add tag | เพิ่มแท็ก |
| `Customers.form.removeTag` | Remove tag {tag} | ลบแท็ก {tag} |
| `Customers.form.savedElsewhere` | Someone else saved: {value} | คนอื่นบันทึกไว้ว่า: {value} |
| `Customers.form.savedEmpty` | Someone else emptied this. | คนอื่นลบข้อมูลช่องนี้แล้ว |
| `Customers.form.reloaded` | This is the latest copy. What you typed is still here: check it, then save. | นี่คือข้อมูลล่าสุด สิ่งที่คุณพิมพ์ยังอยู่ ตรวจสอบแล้วบันทึกได้เลย |
| `Customers.form.problem.nameNeeded` | Type a name. | โปรดใส่ชื่อ |
| `Customers.form.problem.tooLong` | This is too long. | ข้อความนี้ยาวเกินไป |
| `Customers.form.problem.emailInvalid` | Check the email address. | โปรดตรวจสอบอีเมล |
| `Customers.form.problem.tagTooLong` | A tag can have 40 characters at most. | แท็กยาวได้ไม่เกิน 40 ตัวอักษร |
| `Customers.form.problem.tooManyTags` | A customer can have 20 tags at most. | ลูกค้าหนึ่งรายมีได้ไม่เกิน 20 แท็ก |
| `Customers.duplicates.title` | Possible duplicates | อาจเป็นลูกค้าซ้ำ |
| `Customers.duplicates.help` | Check before you save. You can still save. | ตรวจสอบก่อนบันทึก แต่ยังบันทึกได้ |
| `Customers.duplicates.profileHelp` | These may be the same person. | อาจเป็นคนเดียวกัน |
| `Customers.duplicates.match.phone` | Same phone | เบอร์โทรเดียวกัน |
| `Customers.duplicates.match.email` | Same email | อีเมลเดียวกัน |
| `Customers.duplicates.match.name` | Same name | ชื่อเดียวกัน |
| `Customers.duplicates.newTab` | opens in a new tab | เปิดในแท็บใหม่ |
| `Customers.duplicates.contact` | This phone or email is already saved. Choose one: | เบอร์โทรหรืออีเมลนี้มีอยู่แล้ว เลือกอย่างใดอย่างหนึ่ง |
| `Customers.duplicates.useAndAdd` | Use {name} and add these details | ใช้ {name} และเพิ่มข้อมูลเหล่านี้ |
| `Customers.duplicates.addNew` | Add as a new customer | เพิ่มเป็นลูกค้าใหม่ |
| `Customers.duplicates.willAdd` | Will be added to {name}: | ข้อมูลที่จะเพิ่มให้ {name}: |
| `Customers.duplicates.changed` | Someone else changed this customer, so nothing was added. Check what will be added now, then try again. | มีคนอื่นแก้ไขลูกค้ารายนี้ จึงยังไม่ได้เพิ่มอะไร ตรวจสอบว่าจะเพิ่มอะไรบ้าง แล้วลองอีกครั้ง |
| `Customers.duplicates.tryAgain` | Please try again. | กรุณาลองอีกครั้ง |
| `Customers.duplicates.failed` | The possible duplicates couldn't be read. Reload the page to try again. | อ่านรายชื่อลูกค้าที่อาจซ้ำไม่สำเร็จ โหลดหน้าใหม่เพื่อลองอีกครั้ง |
| `Customers.profile.edit` | Edit | แก้ไข |
| `Customers.profile.contact` | Contact | ข้อมูลติดต่อ |
| `Customers.profile.noContact` | No contact details yet. | ยังไม่มีข้อมูลติดต่อ |
| `Customers.profile.archive` | Archive customer | เก็บลูกค้าเข้าคลัง |
| `Customers.profile.unarchive` | Bring customer back | นำลูกค้ากลับมา |
| `Customers.profile.archivedNote` | Archived: not in the list or in New order's search. | เก็บเข้าคลังแล้ว: ไม่แสดงในรายการและการค้นหาของหน้าสร้างคำสั่งซื้อ |
| `Customers.profile.totals` | Totals | ยอดรวม |
| `Customers.profile.totalsIn` | Totals in {currency} | ยอดรวมสกุล {currency} |
| `Customers.profile.totalsHelp` | Drafts are left out. Deposits are not counted. | ไม่รวมฉบับร่าง และไม่นับเงินมัดจำ |
| `Customers.profile.noTotals` | Nothing charged yet. | ยังไม่มียอดเรียกเก็บ |
| `Customers.profile.completed` | {count, plural, =0 {No completed rentals} one {# completed rental} other {# completed rentals}} | {count, plural, =0 {ยังไม่มีการเช่าที่เสร็จสิ้น} other {เช่าเสร็จสิ้นแล้ว # ครั้ง}} |
| `Customers.profile.orders` | Orders | ออเดอร์ |
| `Customers.profile.charged` | Charged | เรียกเก็บ |
| `Customers.profile.paid` | Paid | ชำระแล้ว |
| `Customers.profile.owed` | Owed | ค้างชำระ |
| `Customers.profile.credit` | Credit | เครดิต |
| `Customers.profile.history` | Rental history | ประวัติการเช่า |
| `Customers.profile.noOrders` | No orders yet. | ยังไม่มีออเดอร์ |
| `Customers.profile.ordersFailed` | The orders couldn't be read. Reload the page to try again. | อ่านออเดอร์ไม่สำเร็จ โหลดหน้าใหม่เพื่อลองอีกครั้ง |
| `Customers.flag.explain` | A warning only: the customer can still be put on an order. | เป็นคำเตือนเท่านั้น ยังทำออเดอร์ให้ลูกค้ารายนี้ได้ |
| `Customers.flag.reason` | Reason | เหตุผล |
| `Customers.flag.setBy` | Set by {name}, {when} | ตั้งโดย {name} เมื่อ {when} |
| `Customers.flag.set` | Set Do not rent | ตั้งเป็นห้ามให้เช่า |
| `Customers.flag.change` | Change reason | แก้เหตุผล |
| `Customers.flag.clear` | Clear Do not rent | ยกเลิกห้ามให้เช่า |
| `Customers.flag.reasonHelp` | Staff see this. Write what happened, for example: returned the bike damaged, didn't pay. | พนักงานเห็นข้อความนี้ เขียนว่าเกิดอะไรขึ้น เช่น คืนรถเสียหาย ไม่จ่ายเงิน |
| `Customers.flag.reasonNeeded`, `Customers.refusal.reason_needed` | Write a reason. | โปรดเขียนเหตุผล |
| `Customers.flag.reasonTooLong` | The reason can have 500 characters at most. | เหตุผลยาวได้ไม่เกิน 500 ตัวอักษร |
| `Customers.flag.save` | Save | บันทึก |
| `Customers.flag.confirmClear` | Clear the warning? The reason stays in the customer's changes. | ยกเลิกคำเตือนนี้หรือไม่ เหตุผลจะยังอยู่ในประวัติการแก้ไขของลูกค้า |
| `Customers.changes.title` | Changes | ประวัติการแก้ไข |
| `Customers.changes.none` | No changes yet. | ยังไม่มีการแก้ไข |
| `Customers.changes.failed` | The changes couldn't be read. | อ่านประวัติการแก้ไขไม่สำเร็จ |
| `Customers.changes.system` | System | ระบบ |
| `Customers.changes.created` | Customer added | เพิ่มลูกค้า |
| `Customers.changes.archived` | Archived | เก็บเข้าคลัง |
| `Customers.changes.unarchived` | Brought back | นำกลับมา |
| `Customers.changes.flagSet` | Do not rent set: {reason} | ตั้งห้ามให้เช่า: {reason} |
| `Customers.changes.flagReason` | Do not rent, new reason: {reason} | ห้ามให้เช่า เหตุผลใหม่: {reason} |
| `Customers.changes.flagCleared` | Do not rent cleared | ยกเลิกห้ามให้เช่า |
| `Customers.changes.contact.added` | {field} added | เพิ่ม{field} |
| `Customers.changes.contact.changed` | {field} changed | แก้ไข{field} |
| `Customers.changes.contact.removed` | {field} removed | ลบ{field} |
| `Customers.changes.fieldSet` | {field}: {to} | {field}: {to} |
| `Customers.changes.fieldChanged` | {field}: {from} → {to} | {field}: {from} → {to} |
| `Customers.changes.fieldRemoved` | {field} removed (was: {from}) | ลบ{field} (เดิม: {from}) |
| `Customers.changes.formerMember` | Someone no longer in the team | ผู้ที่ไม่ได้อยู่ในทีมแล้ว |
| `Customers.refusal.not_allowed` | Your role can't do this. | บทบาทของคุณทำรายการนี้ไม่ได้ |
| `Customers.refusal.not_available` | This is not available yet. Nothing was saved. | ยังไม่เปิดใช้งาน และยังไม่มีการบันทึก |
| `Customers.refusal.merged` | This customer was merged into another customer. Nothing was saved. | ลูกค้ารายนี้ถูกรวมเข้ากับลูกค้ารายอื่นแล้ว ยังไม่มีการบันทึก |
| `Customers.refusal.anonymised` | This customer was deleted and can't be changed. Nothing was saved. | ลูกค้ารายนี้ถูกลบแล้ว แก้ไขไม่ได้ และยังไม่มีการบันทึก |
| `Customers.refusal.stale` | Someone else changed this customer. Reload. What you typed stays here. | มีคนอื่นแก้ไขลูกค้ารายนี้แล้ว โปรดโหลดใหม่ สิ่งที่คุณพิมพ์จะยังอยู่ |
| `Customers.refusal.invalid` | Something here can't be saved. Check the fields; nothing was saved. | มีข้อมูลที่บันทึกไม่ได้ โปรดตรวจสอบแต่ละช่อง ยังไม่มีการบันทึก |
| `Customers.refusal.try_again` | Someone else was changing this customer. Nothing was saved: try again. | มีคนอื่นกำลังแก้ไขลูกค้ารายนี้อยู่ ยังไม่มีการบันทึก โปรดลองอีกครั้ง |
| `Customers.refusal.server_error` | The shop's system couldn't do this. Nothing was changed; what you typed is kept. Try again. | ระบบของร้านทำรายการนี้ไม่ได้ ไม่มีการเปลี่ยนแปลง และสิ่งที่พิมพ์ยังอยู่ โปรดลองอีกครั้ง |
| `Customers.refusal.no_answer` | No answer came back (the connection dropped). It may have been saved: check before sending it again. What you typed is kept. | ไม่ได้รับคำตอบกลับ (การเชื่อมต่อขาด) อาจบันทึกแล้ว โปรดตรวจสอบก่อนส่งอีกครั้ง สิ่งที่พิมพ์ยังอยู่ |
| `Customers.readRefusal.again` | The customers couldn't be read. Try again. | อ่านรายชื่อลูกค้าไม่สำเร็จ โปรดลองอีกครั้ง |
| `Customers.readRefusal.no_answer` | No answer came back (the connection dropped). Try again. | ไม่ได้รับคำตอบกลับ (การเชื่อมต่อขาด) โปรดลองอีกครั้ง |

## Cash: the screens and the help articles (PR 365, 23 Dec 2026)

Every new or changed line of the pull request in `en.json` and `th.json`. A line used under several keys is listed once. Claude's translations: for Korn's check.

| Key | English | Thai |
| --- | --- | --- |
| `Nav.cash` | Cash | เงินสด |
| `Cash.title`, `Cash.close.back`, `Cash.card.title` | Cash drawer | ลิ้นชักเงินสด |
| `Cash.intro` | What should be in the drawer, and the daily close. | เงินที่ควรมีในลิ้นชัก และการปิดยอดประจำวัน |
| `Cash.place` | Location | สาขา |
| `Cash.show` | Show | แสดง |
| `Cash.unavailableTitle` | Not available yet | ยังใช้งานไม่ได้ |
| `Cash.unavailable` | The cash close is not available yet. It arrives with the next update of this shop's data. | การปิดยอดเงินสดยังใช้งานไม่ได้ จะใช้ได้เมื่อข้อมูลของร้านได้รับการอัปเดตครั้งถัดไป |
| `Cash.failed` | The cash figures could not be read. Refresh the page to try again. | อ่านยอดเงินสดไม่ได้ รีเฟรชหน้านี้เพื่อลองอีกครั้ง |
| `Cash.drawerNow` | Should be in the drawer now | ตอนนี้ควรมีเงินในลิ้นชัก |
| `Cash.noFloat` | Not known before the first close: type the float when you close the day. | ยังไม่ทราบยอดก่อนการปิดยอดครั้งแรก ให้ใส่เงินทอนตั้งต้นตอนปิดยอด |
| `Cash.sinceClose` | Since the last close | ตั้งแต่ปิดยอดครั้งล่าสุด |
| `Cash.afterClose`, `Cash.groups.afterClose` | After today's close | หลังปิดยอดวันนี้ |
| `Cash.afterCloseHelp` | Counted by the next close. | จะนับในการปิดยอดครั้งถัดไป |
| `Cash.alsoCounts` | The next close also counts: | การปิดยอดครั้งถัดไปจะนับรวม: |
| `Cash.ahead` | Dated tomorrow, not in today's close | ลงวันที่พรุ่งนี้ ไม่รวมในการปิดยอดวันนี้ |
| `Cash.otherTakings` | Not in the drawer: today's other takings | ไม่อยู่ในลิ้นชัก: รายรับช่องทางอื่นของวันนี้ |
| `Cash.received` | Received | รับ |
| `Cash.refunded` | Refunded | คืน |
| `Cash.showRows` | {count, plural, one {# entry} other {# entries}} | {count, plural, other {# รายการ}} |
| `Cash.formerMember` | Someone no longer in the team | ผู้ที่ไม่ได้อยู่ในทีมแล้ว |
| `Cash.reopenAsk` | Something wrong with today's close? Ask the owner or a manager to reopen it. | การปิดยอดวันนี้มีข้อผิดพลาดใช่ไหม ขอให้เจ้าของร้านหรือผู้จัดการเปิดยอดใหม่ |
| `Cash.card.open` | Open the cash page | เปิดหน้าเงินสด |
| `Cash.card.failed` | The cash figures can't be shown right now. | แสดงยอดเงินสดไม่ได้ในขณะนี้ |
| `Cash.status.open` | Not closed yet today | วันนี้ยังไม่ได้ปิดยอด |
| `Cash.status.closed` | Closed {time} by {who}: {difference} | ปิดยอดแล้วเวลา {time} โดย {who}: {difference} |
| `Cash.status.yesterday` | Yesterday was not closed. The next close covers it. | เมื่อวานไม่ได้ปิดยอด การปิดยอดครั้งถัดไปจะรวมให้ |
| `Cash.difference.short` | {amount} short | ขาด {amount} |
| `Cash.difference.over` | {amount} over | เกิน {amount} |
| `Cash.difference.exact` | No difference | ยอดตรงกัน |
| `Cash.lines.float` | Opening float | เงินทอนตั้งต้น |
| `Cash.lines.cash_in` | Cash received | เงินสดรับ |
| `Cash.lines.cash_refunds` | Cash refunds | คืนเงินสด |
| `Cash.lines.cash_paid_out` | Cash paid out | เงินสดจ่ายออก |
| `Cash.lines.cash_collected` | Cash collected | เงินสดที่เก็บออกไป |
| `Cash.lines.deposits` | Deposits (not takings) | เงินมัดจำ (ไม่ใช่รายรับ) |
| `Cash.lines.deposit_cash_in` | Cash deposits taken | รับมัดจำเป็นเงินสด |
| `Cash.lines.deposit_cash_out` | Cash deposits given back | คืนมัดจำเป็นเงินสด |
| `Cash.lines.removed_before` | Already taken out at closing | นำออกไปแล้วตอนปิดยอด |
| `Cash.lines.expected` | Expected in the drawer | ยอดที่ควรมี |
| `Cash.lines.counted` | Counted | ยอดที่นับได้ |
| `Cash.lines.removed` | Taken out at closing | นำออกตอนปิดยอด |
| `Cash.lines.nextFloat` | Left as the next float | เหลือเป็นเงินทอนครั้งถัดไป |
| `Cash.groups.today` | Today | วันนี้ |
| `Cash.groups.notClosed` | {day}, not closed | {day} ไม่ได้ปิดยอด |
| `Cash.groups.late` | {day}, recorded after its close | {day} บันทึกหลังปิดยอดของวันนั้น |
| `Cash.row.order` | Order #{number} | ออเดอร์ #{number} |
| `Cash.row.takenBy` | Taken by {who} | ผู้รับเงินไป: {who} |
| `Cash.row.paidBy` | Paid by {who} | ผู้จ่าย: {who} |
| `Cash.row.recordedBy` | recorded by {who} | บันทึกโดย {who} |
| `Cash.voided.title` | Voided today (counted in nothing) | ยกเลิกแล้ววันนี้ (ไม่นับในยอดใด) |
| `Cash.voided.by` | Voided {time} by {who}: {reason} | ยกเลิกเวลา {time} โดย {who}: {reason} |
| `Cash.actions.expense` | Cash paid out | จ่ายเงินสดออก |
| `Cash.actions.collect` | Collect cash | เก็บเงินสดออก |
| `Cash.actions.close`, `Cash.close.submit` | Close the day | ปิดยอดวันนี้ |
| `Cash.actions.reopen` | Reopen today's close | เปิดยอดวันนี้ใหม่ |
| `Cash.actions.void` | Void | ยกเลิก |
| `Cash.actions.past`, `Cash.past.title` | Past closes | การปิดยอดที่ผ่านมา |
| `Cash.form.amount` | Amount | จำนวนเงิน |
| `Cash.form.category` | What for | ใช้เพื่อ |
| `Cash.form.description` | What was bought or paid | ซื้อหรือจ่ายค่าอะไร |
| `Cash.form.paidBy` | Paid by | ผู้จ่าย |
| `Cash.form.collectedBy` | Who took the cash | ใครรับเงินไป |
| `Cash.form.choose` | Choose a person | เลือกบุคคล |
| `Cash.form.me` | {name} (you) | {name} (คุณ) |
| `Cash.form.collectedToday` | Already collected today, not counted by a close yet | วันนี้เก็บเงินสดออกไปแล้ว ยังไม่ได้นับในการปิดยอด |
| `Cash.form.collectedRow` | taken by {taker} {time}, recorded by {recorder} | ผู้รับเงินไป: {taker} เวลา {time} บันทึกโดย {recorder} |
| `Cash.form.oneEntry` | Cash taken to pay for something is "Cash paid out" only, never "Collect cash" as well. | เงินสดที่นำไปจ่ายค่าของหรือบริการ ให้บันทึกที่ "จ่ายเงินสดออก" เท่านั้น อย่าบันทึกที่ "เก็บเงินสดออก" ซ้ำ |
| `Cash.form.collectNote`, `Cash.close.noteOptional` | Note (optional) | หมายเหตุ (ไม่บังคับ) |
| `Cash.form.collectNoteHelp` | Someone outside the team took it? Name them here. | คนนอกทีมรับไปใช่ไหม ใส่ชื่อไว้ที่นี่ |
| `Cash.form.dated` | It is dated now. | ลงเวลาเป็นตอนนี้ |
| `Cash.form.record` | Record | บันทึก |
| `Cash.form.working` | Saving… | กำลังบันทึก… |
| `Cash.form.voidReason` | Why is it voided? | ยกเลิกเพราะอะไร |
| `Cash.form.voidTitle` | Void {amount}? | ยกเลิก {amount} ใช่ไหม |
| `Cash.form.voidHelp` | Recorded by mistake, or all the cash was put back: void it. Only a part was put back: void it and record the smaller amount. | บันทึกผิดหรือคืนเงินครบแล้ว: ให้ยกเลิก หากคืนเพียงบางส่วน: ให้ยกเลิกแล้วบันทึกยอดที่น้อยลงใหม่ |
| `Cash.form.voidConfirm` | Void it | ยืนยันยกเลิก |
| `Cash.form.reopenReason` | Why is it reopened? | เปิดยอดใหม่เพราะอะไร |
| `Cash.form.reopenHelp` | The close is kept and marked reopened. Its cash is counted again when you close the day again. | ระบบเก็บการปิดยอดเดิมไว้และทำเครื่องหมายว่าเปิดใหม่ เงินสดในนั้นจะนับอีกครั้งเมื่อปิดยอดใหม่ |
| `Cash.form.reopenConfirm` | Reopen | เปิดยอดใหม่ |
| `Cash.category.fuel` | Fuel | น้ำมัน |
| `Cash.category.parts` | Parts | อะไหล่ |
| `Cash.category.supplies` | Supplies | ของใช้ |
| `Cash.category.repair` | Repair | ค่าซ่อม |
| `Cash.category.delivery` | Delivery | ค่าส่ง |
| `Cash.category.other`, `Cash.method.other` | Other | อื่น ๆ |
| `Cash.hint.over` | More than the {amount} expected in the drawer. | มากกว่า {amount} ที่ควรมีในลิ้นชัก |
| `Cash.hint.closedAsk` | Was it already entered as taken out at closing? Then don't record it. | ใส่เป็นเงินที่นำออกตอนปิดยอดไปแล้วหรือยัง ถ้าใส่แล้ว ไม่ต้องบันทึกอีก |
| `Cash.hint.closedReopen` | Taken before the count? Reopen today's close first. | รับเงินไปก่อนนับเงินใช่ไหม ให้เปิดยอดวันนี้ใหม่ก่อน |
| `Cash.hint.closedStaff` | Taken before the count? Ask the owner or a manager to reopen today's close. | รับเงินไปก่อนนับเงินใช่ไหม ขอให้เจ้าของร้านหรือผู้จัดการเปิดยอดวันนี้ใหม่ |
| `Cash.hint.closedConfirm` | Not entered yet: record it | ยังไม่ได้ใส่: บันทึก |
| `Cash.hint.dayPassed` | Taken before the close of {day} and never recorded? That close can't be reopened any more: record it now and explain it in the next close's note. | รับเงินไปก่อนปิดยอด {day} แต่ยังไม่ได้บันทึกใช่ไหม ยอดนั้นเปิดใหม่ไม่ได้แล้ว ให้บันทึกตอนนี้และอธิบายในหมายเหตุของการปิดยอดครั้งถัดไป |
| `Cash.hint.takenOut` | {amount} of collected cash is already recorded. Is this the same money? Then leave this empty. | บันทึกเงินสดที่เก็บออกไปแล้ว {amount} เงินนี้เป็นก้อนเดียวกันไหม ถ้าใช่ ให้เว้นช่องนี้ว่างไว้ |
| `Cash.hint.takenOutConfirm` | Not the same money: close the day | คนละก้อนกัน: ปิดยอดวันนี้ |
| `Cash.close.title` | Close {day} | ปิดยอด {day} |
| `Cash.close.firstFloat` | First close: type the cash the drawer started the day with. | ปิดยอดครั้งแรก: ใส่เงินสดที่มีในลิ้นชักตอนเริ่มวัน |
| `Cash.close.floatLeft` | Left at the last close, {day}. | เหลือจากการปิดยอดครั้งล่าสุด {day} |
| `Cash.close.floatReopened` | The float of the close that was reopened. | เงินทอนตั้งต้นของการปิดยอดที่เปิดใหม่ |
| `Cash.close.floatLess` | The opening float is {amount} less than the last close left. Add a note. | เงินทอนตั้งต้นน้อยกว่าที่เหลือจากการปิดยอดครั้งล่าสุดอยู่ {amount} กรุณาใส่หมายเหตุ |
| `Cash.close.floatMore` | The opening float is {amount} more than the last close left. Add a note. | เงินทอนตั้งต้นมากกว่าที่เหลือจากการปิดยอดครั้งล่าสุดอยู่ {amount} กรุณาใส่หมายเหตุ |
| `Cash.close.reopenedLess` | The opening float is {amount} less than the float of the close that was reopened. Add a note. | เงินทอนตั้งต้นน้อยกว่าเงินทอนตั้งต้นของการปิดยอดที่เปิดใหม่อยู่ {amount} กรุณาใส่หมายเหตุ |
| `Cash.close.reopenedMore` | The opening float is {amount} more than the float of the close that was reopened. Add a note. | เงินทอนตั้งต้นมากกว่าเงินทอนตั้งต้นของการปิดยอดที่เปิดใหม่อยู่ {amount} กรุณาใส่หมายเหตุ |
| `Cash.close.count` | Cash counted in the drawer | เงินสดที่นับได้ในลิ้นชัก |
| `Cash.close.countHelp` | Count all the cash in the drawer, before you take any out. | นับเงินสดทั้งหมดในลิ้นชัก ก่อนนำเงินออก |
| `Cash.close.before` | Already taken out | นำออกไปแล้ว |
| `Cash.close.beforeHelp` | Taken out at the close that was reopened. Put back? Lower it and say so in the note. | นำออกตอนปิดยอดที่เปิดใหม่ หากนำกลับมาแล้ว ให้ลดยอดและเขียนไว้ในหมายเหตุ |
| `Cash.close.takenNow` | Taken out now (optional) | นำออกตอนนี้ (ไม่บังคับ) |
| `Cash.close.takenNowHelp` | To the bank or the owner, after the count. Don't enter collected cash again. | นำไปฝากธนาคารหรือให้เจ้าของร้านหลังนับเงิน อย่าใส่เงินสดที่เก็บออกไปแล้วซ้ำ |
| `Cash.close.countedAll` | Counted, with what was already taken out | ยอดนับรวมเงินที่นำออกไปแล้ว |
| `Cash.close.note`, `Cash.past.note` | Note | หมายเหตุ |
| `Cash.close.noteHelp` | Say what may explain it. | อธิบายสาเหตุที่เป็นไปได้ |
| `Cash.close.before_figure` | Before | ก่อนหน้า |
| `Cash.close.now_figure` | Now | ตอนนี้ |
| `Cash.close.typeCount` | Type the count to see the difference. | ใส่ยอดที่นับได้เพื่อดูส่วนต่าง |
| `Cash.close.alreadyClosed` | Today is already closed. | วันนี้ปิดยอดแล้ว |
| `Cash.problem.required` | Type an amount; 0 is fine. | ใส่จำนวนเงิน ใส่ 0 ได้ |
| `Cash.problem.invalid` | Type an amount like {example}. | ใส่จำนวนเงินในรูปแบบ {example} |
| `Cash.problem.aboveZero` | Type an amount above 0. | ใส่จำนวนเงินที่มากกว่า 0 |
| `Cash.problem.beforeTooMuch` | Not more than the {amount} that was taken out. More taken out now goes in "Taken out now". | ต้องไม่เกิน {amount} ที่นำออกไปแล้ว หากนำออกเพิ่มตอนนี้ ให้ใส่ในช่อง "นำออกตอนนี้" |
| `Cash.problem.takenTooMuch` | Not more than was counted in the drawer. | ต้องไม่เกินยอดที่นับได้ในลิ้นชัก |
| `Cash.problem.note` | A note is needed. | ต้องใส่หมายเหตุ |
| `Cash.problem.text` | Fill this in. | กรอกช่องนี้ |
| `Cash.problem.person` | Choose who took it. | เลือกผู้รับเงินไป |
| `Cash.problem.category` | Choose what it was for. | เลือกว่าใช้เพื่ออะไร |
| `Cash.done.recorded` | Recorded. | บันทึกแล้ว |
| `Cash.done.repeat` | Already recorded at {time}. It was not recorded twice. | บันทึกไว้แล้วเมื่อ {time} ไม่ได้บันทึกซ้ำ |
| `Cash.done.repeatVoided` | Already recorded at {time}, and voided since. If the cash did leave the drawer, record it again. | บันทึกไว้แล้วเมื่อ {time} และถูกยกเลิกในภายหลัง หากเงินออกจากลิ้นชักจริง ให้บันทึกใหม่ |
| `Cash.done.voided` | Voided. | ยกเลิกแล้ว |
| `Cash.done.reopened` | Reopened. Close the day again when you have counted. | เปิดยอดใหม่แล้ว นับเงินแล้วปิดยอดอีกครั้ง |
| `Cash.refusal.try_again` | Please try again. Nothing was saved, and what you typed is still here. | กรุณาลองอีกครั้ง ยังไม่มีการบันทึก และข้อมูลที่ใส่ไว้ยังอยู่ |
| `Cash.refusal.no_answer` | No answer came back. Try again: it is never saved twice. | ไม่ได้รับคำตอบจากระบบ ลองอีกครั้งได้ ระบบจะไม่บันทึกซ้ำ |
| `Cash.refusal.failed` | Something went wrong and nothing was saved. Try again. | เกิดข้อผิดพลาดและยังไม่มีการบันทึก ลองอีกครั้ง |
| `Cash.refusal.unavailable` | Not available yet. | ยังใช้งานไม่ได้ |
| `Cash.refusal.not_allowed` | Your role can't do this. | บทบาทของคุณทำรายการนี้ไม่ได้ |
| `Cash.refusal.invalid_request` | Something typed was not accepted. Check the form. | ข้อมูลบางอย่างไม่ถูกต้อง ตรวจสอบแบบฟอร์มอีกครั้ง |
| `Cash.refusal.key_reused` | An earlier try from this form was saved with other details. Go back and look at the list before you record anything more. | ครั้งก่อนจากแบบฟอร์มนี้ถูกบันทึกไปแล้วด้วยข้อมูลอื่น กลับไปดูรายการก่อนบันทึกเพิ่ม |
| `Cash.refusal.not_found` | It is not there any more. Go back and refresh. | ไม่พบรายการนี้แล้ว กลับไปและรีเฟรช |
| `Cash.refusal.invalid_payer`, `Cash.refusal.invalid_collector` | That person is no longer in the team. Choose someone else. | บุคคลนี้ไม่ได้อยู่ในทีมแล้ว เลือกคนอื่น |
| `Cash.refusal.reason_needed` | Say why. | ใส่เหตุผล |
| `Cash.refusal.already_voided` | It was voided already. | รายการนี้ถูกยกเลิกไปแล้ว |
| `Cash.refusal.expense_closed`, `Cash.refusal.collection_closed` | A close has counted it, so it can't be voided. If it was today's close, reopen that first. | การปิดยอดนับรายการนี้แล้ว จึงยกเลิกไม่ได้ หากเป็นการปิดยอดวันนี้ ให้เปิดยอดใหม่ก่อน |
| `Cash.refusal.closed_since` | The day was closed while this form was open. Read the question above, then record it if it still applies. | มีการปิดยอดขณะที่แบบฟอร์มนี้เปิดอยู่ อ่านคำถามด้านบน แล้วบันทึกหากยังจำเป็น |
| `Cash.refusal.collected_since` | Cash was collected while this form was open. Look at the list above, and record yours only if it is not there. | มีการเก็บเงินสดออกขณะที่แบบฟอร์มนี้เปิดอยู่ ดูรายการด้านบน แล้วบันทึกเฉพาะเมื่อยังไม่มีรายการของคุณ |
| `Cash.refusal.figures_changed` | The cash moved while you were counting. Nothing was saved. Look at the new figures, then close again. | ยอดเงินสดมีการเปลี่ยนแปลงระหว่างที่นับ ยังไม่มีการบันทึก ตรวจสอบยอดใหม่แล้วปิดยอดอีกครั้ง |
| `Cash.refusal.note_needed` | A note is needed. Nothing was saved. | ต้องใส่หมายเหตุ ยังไม่มีการบันทึก |
| `Cash.refusal.date_changed` | It is past midnight: this close is now for {day}. Nothing was saved. Check it, then close again. | เลยเที่ยงคืนแล้ว การปิดยอดนี้จะเป็นของ {day} ยังไม่มีการบันทึก ตรวจสอบแล้วปิดยอดอีกครั้ง |
| `Cash.refusal.already_closed` | The day was already closed. Nothing was saved. | วันนี้ปิดยอดไปแล้ว ยังไม่มีการบันทึก |
| `Cash.refusal.alreadyClosedBy` | Closed at {time} by {who}. Nothing was saved. | ปิดยอดแล้วเวลา {time} โดย {who} ยังไม่มีการบันทึก |
| `Cash.refusal.earlier_than_last_close` | A later day is closed already, so this day can't be closed. | มีการปิดยอดของวันถัดไปแล้ว จึงปิดยอดวันนี้ไม่ได้ |
| `Cash.refusal.already_reopened` | It was reopened already. | เปิดยอดใหม่ไปแล้ว |
| `Cash.refusal.not_today` | Only today's close can be reopened. Explain it in the next close's note. | เปิดใหม่ได้เฉพาะการปิดยอดของวันนี้ ให้อธิบายในหมายเหตุของการปิดยอดครั้งถัดไป |
| `Cash.refusal.not_latest` | A later close started from this one, so it can't be reopened. | มีการปิดยอดครั้งต่อมาที่เริ่มจากยอดนี้แล้ว จึงเปิดใหม่ไม่ได้ |
| `Cash.past.none` | No day has been closed yet. | ยังไม่มีวันที่ปิดยอด |
| `Cash.past.older` | Older | เก่ากว่า |
| `Cash.past.newest` | Newest | ล่าสุด |
| `Cash.past.by` | Closed {time} by {who} | ปิดยอดเวลา {time} โดย {who} |
| `Cash.past.reopened` | Reopened | เปิดใหม่แล้ว |
| `Cash.past.reopenedBy` | Reopened {time} by {who}: {reason} | เปิดยอดใหม่เวลา {time} โดย {who}: {reason} |
| `Cash.past.counts` | What it counted | รายการที่นับ |
| `Cash.past.nothing` | No cash moved. | ไม่มีรายการเงินสด |
| `Cash.past.late` | recorded after its close | บันทึกหลังปิดยอดของวันนั้น |
| `Cash.past.detailTitle` | Close of {day} | การปิดยอดของ {day} |
| `Cash.past.floatLess` | {amount} less float than the last close had left. | เงินทอนน้อยกว่าที่เหลือจากการปิดยอดครั้งก่อนอยู่ {amount} |
| `Cash.past.floatMore` | {amount} more float than the last close had left. | เงินทอนมากกว่าที่เหลือจากการปิดยอดครั้งก่อนอยู่ {amount} |
| `Cash.method.transfer` | Transfer | โอนเงิน |
| `Cash.method.card` | Card (online) | บัตร (ออนไลน์) |
| `Cash.method.promptpay` | PromptPay | พร้อมเพย์ |
| `Cash.method.deposit` | Kept from deposits | หักจากเงินมัดจำ |

**The help articles.** Ten new Thai articles (Claude's translations, for Korn's review): four in `docs/help/th/customers/` and six in `docs/help/th/cash/`, each mirroring the English article at the same path under `docs/help/en/`. Their bold quotations are words of `th.json` (checked by `apps/platform/tests/help-articles.test.ts`), so a change to a quoted line is made in the article too. The five sentences the writer was least sure of:

| Article (`docs/help/th/…`) | English | Thai |
| --- | --- | --- |
| `cash/what-the-drawer-figure-means.md` | After a close is reopened, cash already taken out at that close is also taken off | หลังเปิดยอดใหม่ เงินที่นำออกไปแล้วตอนปิดยอดครั้งนั้นจะถูกหักด้วย |
| `cash/close-the-day.md` | **Counted, with what was already taken out** adds it to your count. | **ยอดนับรวมเงินที่นำออกไปแล้ว** จะบวกยอดนั้นกับที่คุณนับ |
| `cash/collect-cash.md` | when someone takes cash out of the drawer and does not spend it on something | เมื่อมีคนนำเงินสดออกจากลิ้นชักโดยไม่ได้นำไปจ่ายค่าอะไร |
| `cash/past-closes.md` | An entry dated on a day that was already closed | รายการที่ลงวันที่ของวันที่ปิดยอดไปแล้ว |
| `customers/do-not-rent.md` | It is a warning only. It never blocks. | เป็นคำเตือนเท่านั้น ไม่บล็อกอะไร |

## Team invitations: the Team page panel and its help articles (23 Dec 2026)

New Thai lines on the branch `platform/team-invites-panel`. The English is final. **The Thai is Claude's provisional line; please check.** `Team.inviteLater` is gone. `Picker.noShopBody` and `Picker.noShopBodyNoEmail` are changed: they said that inviting people comes later. Words chosen: ลิงก์คำเชิญ (invitation link), รอเข้าร่วม (waiting to join), ลิงก์ที่เปิดอยู่ (open links), ยกเลิกคำเชิญ (withdraw), รายการแชร์ของเครื่อง (the device's share list).

| Key | English | Thai |
| --- | --- | --- |
| `Team.invite.title` | Invite someone | เชิญคนเข้าทีม |
| `Team.invite.note` | Note (only owners and managers see it) | บันทึก (เห็นเฉพาะเจ้าของและผู้จัดการ) |
| `Team.invite.create` | Create link | สร้างลิงก์ |
| `Team.invite.link` | Invitation link | ลิงก์คำเชิญ |
| `Team.invite.send` | Send in LINE | ส่งทาง LINE |
| `Team.invite.sendHelp` | Send in LINE opens your device's share list. Choose LINE there. | ปุ่มส่งทาง LINE จะเปิดรายการแชร์ของเครื่อง โปรดเลือก LINE |
| `Team.invite.copy` | Copy link | คัดลอกลิงก์ |
| `Team.invite.copied` | Copied | คัดลอกแล้ว |
| `Team.invite.pasteHelp` | Copy the link, then paste it into a LINE chat. | คัดลอกลิงก์ แล้ววางในแชต LINE |
| `Team.invite.copyFailed` | The link couldn't be copied. Press and hold it to copy it yourself. | คัดลอกลิงก์ไม่ได้ โปรดกดค้างที่ลิงก์เพื่อคัดลอกเอง |
| `Team.invite.message` | {shop}: open this link to join the team.<br>{link} | {shop}: เปิดลิงก์นี้เพื่อเข้าร่วมทีม<br>{link} |
| `Team.invite.madeHelp` | This link works once, until {day}. Send it only to the person you're inviting. Anyone who has it can join. | ลิงก์นี้ใช้ได้ครั้งเดียว ถึง{day} โปรดส่งให้เฉพาะคนที่คุณต้องการเชิญ ใครก็ตามที่มีลิงก์นี้เข้าร่วมได้ |
| `Team.invite.onlyNow` | The link is shown only now. If you lose it, make a new one. | ลิงก์จะแสดงเพียงครั้งนี้ หากทำหาย โปรดสร้างลิงก์ใหม่ |
| `Team.invite.waiting` | Waiting to join | รอเข้าร่วม |
| `Team.invite.noneOpen` | No open links. | ไม่มีลิงก์ที่เปิดอยู่ |
| `Team.invite.listFailed` | The invitation links couldn't be read. Refresh the page to see them. | อ่านรายการลิงก์คำเชิญไม่ได้ โปรดรีเฟรชหน้านี้เพื่อดูลิงก์ |
| `Team.invite.until` | until {day} | ถึง{day} |
| `Team.invite.withdraw` | Withdraw | ยกเลิกคำเชิญ |
| `Team.invite.withdrawn` | The link is withdrawn. | ยกเลิกลิงก์แล้ว |
| `Team.invite.again` | Make a new link | สร้างลิงก์ใหม่ |
| `Team.invite.againHelp` | A new link takes the old one's place. The old one stops working. | ลิงก์ใหม่จะแทนที่ลิงก์เดิม และลิงก์เดิมจะใช้ไม่ได้อีก |
| `Team.invite.joinedNote` | Joined with a link: {name}, {note} | เข้าร่วมด้วยลิงก์: {name}, {note} |
| `Team.invite.joined` | Joined with a link: {name} | เข้าร่วมด้วยลิงก์: {name} |
| `Team.invite.usedBy` | {name} has already joined with this link. | {name} เข้าร่วมด้วยลิงก์นี้แล้ว |
| `Team.invite.usedByNoName` | Someone has already joined with this link. | มีคนเข้าร่วมด้วยลิงก์นี้แล้ว |
| `Team.invite.notOpen` | This link is no longer open, so no new link was made. | ลิงก์นี้ไม่เปิดใช้แล้ว จึงไม่ได้สร้างลิงก์ใหม่ |
| `Team.invite.limitReached` | This shop has 20 open links. Withdraw one first, or ask an owner. | ร้านนี้มีลิงก์ที่เปิดอยู่ 20 ลิงก์ โปรดยกเลิกหนึ่งลิงก์ก่อน หรือขอให้เจ้าของช่วย |
| `Team.invite.noteTooLong` | The note can have at most 80 characters. | บันทึกยาวได้ไม่เกิน 80 ตัวอักษร |
| `Team.invite.noAddress` | Links can't be made here: this site's address isn't set. | สร้างลิงก์ที่นี่ไม่ได้ เพราะยังไม่ได้ตั้งที่อยู่ของเว็บไซต์นี้ |
| `Team.invite.noMainLocation` | This shop has no main location, so no link can be made. Set it on the Locations page first. | ร้านนี้ยังไม่มีสาขาหลัก จึงสร้างลิงก์ไม่ได้ โปรดตั้งสาขาหลักในหน้าสาขาก่อน |
| `Team.invite.maybeMade` | No answer came back. A link may have been made: look under Waiting to join. If it is there, press Make a new link on it. | ไม่ได้รับคำตอบกลับ ลิงก์อาจถูกสร้างแล้ว โปรดดูที่ "รอเข้าร่วม" หากมีลิงก์นั้นอยู่ โปรดกด "สร้างลิงก์ใหม่" ที่ลิงก์นั้น |
| `Team.invite.typedKept` | What you typed is kept. | ข้อมูลที่กรอกยังอยู่ |
| `Team.invite.reminder` | {count, plural, =1 {1 invitation link is still open. Withdraw it if {name} may have it.} other {# invitation links are still open. Withdraw any that {name} may have.}} | {count, plural, =1 {ยังมีลิงก์คำเชิญที่เปิดอยู่ 1 ลิงก์ โปรดยกเลิกหาก {name} อาจมีลิงก์นี้} other {ยังมีลิงก์คำเชิญที่เปิดอยู่ # ลิงก์ โปรดยกเลิกลิงก์ที่ {name} อาจมีอยู่}} |
| `Team.invite.reminderUnread` | Invitation links may still be open, but they couldn't be read. Refresh the page and look at the open links. Withdraw any that {name} may have. | อาจยังมีลิงก์คำเชิญที่เปิดอยู่ แต่อ่านรายการไม่ได้ โปรดรีเฟรชหน้านี้แล้วดูลิงก์ที่เปิดอยู่ และยกเลิกลิงก์ที่ {name} อาจมีอยู่ |
| `Team.invite.thisPerson` | this person | บุคคลนี้ |
| `Team.invite.seeOpen` | See open links | ดูลิงก์ที่เปิดอยู่ |
| `Picker.noShopBody` | You're signed in as {email}, but you're not in a shop's team yet. Ask the shop for an invitation link. | คุณเข้าสู่ระบบในชื่อ {email} แต่ยังไม่ได้อยู่ในทีมของร้านใด โปรดขอลิงก์คำเชิญจากร้าน |
| `Picker.noShopBodyNoEmail` | You're signed in, but you're not in a shop's team yet. Ask the shop for an invitation link. | คุณเข้าสู่ระบบแล้ว แต่ยังไม่ได้อยู่ในทีมของร้านใด โปรดขอลิงก์คำเชิญจากร้าน |

New Thai help articles (Claude's translations), each mirroring the English one at the same path. They quote `th.json` word for word (`apps/platform/tests/help-articles.test.ts`), so a corrected line is corrected in the article too.

| Article (`docs/help/th/…`) | English original |
| --- | --- |
| `team/invite-someone.md` | `docs/help/en/team/invite-someone.md` |
| `team/remove-someone.md` | `docs/help/en/team/remove-someone.md` |
| `team/change-a-role.md` | `docs/help/en/team/change-a-role.md` |
| `team/what-each-role-can-do.md` | `docs/help/en/team/what-each-role-can-do.md` |
| `account/sign-in.md` | `docs/help/en/account/sign-in.md` |

## Customers: help for merging and deleting a customer (23 Dec 2026)

New Thai help articles (Claude's translations), each mirroring the English one at the same path. They quote `th.json` word for word (`apps/platform/tests/help-articles.test.ts`), so a corrected line is corrected in the article too.

| Article (`docs/help/th/…`) | English original |
| --- | --- |
| `customers/merge-two-customers.md` | `docs/help/en/customers/merge-two-customers.md` |
| `customers/delete-a-customer.md` | `docs/help/en/customers/delete-a-customer.md` |

New lines in Thai articles there already were.

| Article (`docs/help/th/…`) | New Thai |
| --- | --- |
| `customers/archive-a-customer.md` | การเก็บเข้าคลังไม่ลบข้อมูลใด ถ้าต้องการลบข้อมูลของลูกค้า ดู [ลบลูกค้า] ถ้าคนเดียวกันอยู่ในรายการสองครั้ง ดู [รวมลูกค้าสองราย] |
| `customers/find-a-customer.md` | อาจเป็นลูกค้าซ้ำ (เจ้าของและผู้จัดการ): กด รวม ถ้าสองรายเป็นคนเดียวกัน ดู [รวมลูกค้าสองราย] |
| `customers/find-a-customer.md` | ด้านล่าง ลบลูกค้า (เจ้าของร้านเท่านั้น) ดู [ลบลูกค้า] |
| `customers/add-or-edit-a-customer.md` | ถ้าคนเดียวกันอยู่ในรายการสองครั้ง ดู [รวมลูกค้าสองราย] ถ้าต้องการลบข้อมูลของลูกค้า ดู [ลบลูกค้า] |
| `customers/do-not-rent.md` | การรวมและการลบ |
| `customers/do-not-rent.md` | เมื่อรวมลูกค้า คำเตือนจะอยู่กับรายที่เก็บไว้ |
| `customers/do-not-rent.md` | เมื่อลบลูกค้า คำเตือนและเหตุผลจะหายไป รวมถึงในประวัติการแก้ไข |
| `team/what-each-role-can-do.md` | รวมลูกค้าสองราย, ลบลูกค้า (two rows of the table) |

## Fleet care: help for jobs, the due list and the odometer (24 Dec 2026)

New Thai help articles (Claude's translations), each mirroring the English one at the same path. They quote `th.json` word for word (`apps/platform/tests/help-articles.test.ts`), so a corrected line is corrected in the article too. The screen messages of fleet care 7 are in `th.json`, not listed here.

| Article (`docs/help/th/…`) | English original |
| --- | --- |
| `fleet/update-odometer.md` | `docs/help/en/fleet/update-odometer.md` |
| `maintenance/see-services-due.md` | `docs/help/en/maintenance/see-services-due.md` |
| `maintenance/use-the-bike-card.md` | `docs/help/en/maintenance/use-the-bike-card.md` |
| `maintenance/log-a-job.md` | `docs/help/en/maintenance/log-a-job.md` |
| `maintenance/change-close-or-void-a-job.md` | `docs/help/en/maintenance/change-close-or-void-a-job.md` |

New lines in Thai articles there already were.

| Article (`docs/help/th/…`) | New Thai |
| --- | --- |
| `fleet/see-what-service-is-due.md` | บันทึกงานได้ที่ งานซ่อมบำรุง ในหน้าเดียวกัน ดูทุกคันพร้อมกันได้ที่ [ดูว่ารถคันไหนถึงกำหนดเช็กระยะ] |
| `fleet/see-what-service-is-due.md` | หลังเปลี่ยนเลขไมล์ใหม่ (the section) |
| `shop-settings/set-up-fleet-care.md` | เลือกว่าจะเก็บค่าใช้จ่ายของงานหรือไม่ (the section) |
| `dashboard/today-board.md` | แสดงงานเช็กระยะที่เลยกำหนด (คนขับไม่เห็น) และการต่อภาษีและประกันที่หมดอายุแล้ว |
| `team/what-each-role-can-do.md` | รายการเช็กระยะที่ถึงกำหนด; งานซ่อมบำรุง (three new rows of the Fleet table) |

## Extra charges: screen messages and help (24 Dec 2026)

New Thai in PR 378 (`apps/platform/messages/th.json`), a draft for Korn.

| Key | English | Thai |
| --- | --- | --- |
| `OrderPage.chargeName.staff_charge` | Extra charge | ค่าใช้จ่ายเพิ่มเติม |
| `OrderActions.refusal.not_picked_up` | This vehicle hasn't been picked up, so nothing can be charged for it. Nothing was saved. | รถคันนี้ยังไม่ได้รับออกไป จึงเรียกเก็บค่าใช้จ่ายไม่ได้ ยังไม่มีการบันทึก |
| `OrderActions.refusal.order_canceled` | The order is canceled: its charges can't be changed. | คำสั่งซื้อนี้ถูกยกเลิกแล้ว จึงแก้ไขรายการเรียกเก็บไม่ได้ |
| `OrderActions.refusal.unit_not_on_order` | This vehicle is no longer on the order. Nothing was saved: choose the vehicle again. | รถคันนี้ไม่อยู่ในคำสั่งซื้อแล้ว ยังไม่มีการบันทึก โปรดเลือกรถอีกครั้ง |
| `OrderActions.refusal.invalid_amount` | The amount must be above 0 and at most {max}. Nothing was saved. | จำนวนเงินต้องมากกว่า 0 และไม่เกิน {max} ยังไม่มีการบันทึก |
| `OrderActions.refusal.note_needed` | Write in the note what the charge is for. Nothing was saved. | โปรดเขียนในหมายเหตุว่าเป็นค่าอะไร ยังไม่มีการบันทึก |
| `OrderActions.refusal.key_reused` | Your first press was saved, with what was typed then: look at the order. For another charge, close this and start again. | การกดครั้งแรกถูกบันทึกแล้วตามข้อมูลที่กรอกตอนนั้น โปรดดูในคำสั่งซื้อ หากต้องการเพิ่มอีกรายการ ให้ปิดหน้าต่างนี้แล้วเริ่มใหม่ |
| `OrderActions.refusal.key_reused_unit_charge` | Your first press was saved, with what was typed then. For another charge, close this and start again. | การกดครั้งแรกถูกบันทึกแล้วตามข้อมูลที่กรอกตอนนั้น หากต้องการเพิ่มอีกรายการ ให้ปิดหน้าต่างนี้แล้วเริ่มใหม่ |
| `OrderActions.refusal.has_payments` | Money is on this charge, so it wasn't removed. An owner or a manager must give the money back first. | มีเงินชำระในรายการนี้แล้ว จึงยังไม่ได้นำออก เจ้าของร้านหรือผู้จัดการต้องคืนเงินก่อน |
| `OrderActions.refusal.not_rented` | This vehicle isn't out and hasn't come back from a rental, so there is nobody to charge. Nothing was saved. | รถคันนี้ไม่ได้อยู่กับลูกค้าและยังไม่เคยคืนจากการเช่า จึงไม่มีลูกค้าให้เรียกเก็บ ยังไม่มีการบันทึก |
| `OrderActions.refusal.ask_owner_or_manager` | This vehicle's last rental is closed. Ask an owner or a manager. Nothing was saved. | การเช่าล่าสุดของรถคันนี้ปิดแล้ว โปรดแจ้งเจ้าของร้านหรือผู้จัดการ ยังไม่มีการบันทึก |
| `OrderActions.refusal.handover_changed` | This vehicle changed hands after you opened this. Nothing was saved. Look at the new time below: save again only if the charge is for that rental. If it was for the rental before, ask the staff. | รถคันนี้เปลี่ยนมือหลังจากที่คุณเปิดหน้านี้ ยังไม่มีการบันทึก โปรดดูเวลาใหม่ด้านล่าง แล้วบันทึกอีกครั้งเฉพาะเมื่อเป็นค่าใช้จ่ายของการเช่านั้น หากเป็นของการเช่าก่อนหน้า โปรดแจ้งพนักงาน |
| `OrderActions.refusal.handover_changed_unread` | This vehicle changed hands after you opened this. Nothing was saved. If the charge was for the rental before, ask the staff. | รถคันนี้เปลี่ยนมือหลังจากที่คุณเปิดหน้านี้ ยังไม่มีการบันทึก หากเป็นค่าใช้จ่ายของการเช่าก่อนหน้า โปรดแจ้งพนักงาน |
| `OrderActions.refusal.no_answer_add_charge` | No answer came back. The charge may have been saved: look at the order. Pressing again never adds it twice. | ไม่ได้รับคำตอบกลับ ค่าใช้จ่ายอาจถูกบันทึกแล้ว โปรดดูในคำสั่งซื้อ การกดอีกครั้งจะไม่เพิ่มซ้ำ |
| `OrderActions.refusal.no_answer_add_charge_closed` | No answer came back. The charge may have been saved: look under Charges before you add it again. | ไม่ได้รับคำตอบกลับ ค่าใช้จ่ายอาจถูกบันทึกแล้ว โปรดดูในรายการเรียกเก็บก่อนเพิ่มอีกครั้ง |
| `OrderActions.refusal.no_answer_unit_charge` | No answer came back. The charge may have been saved. Press again to be sure: it is never added twice. | ไม่ได้รับคำตอบกลับ ค่าใช้จ่ายอาจถูกบันทึกแล้ว กดอีกครั้งเพื่อความแน่ใจ ระบบจะไม่เพิ่มซ้ำ |
| `OrderActions.refusal.reason_needed_void_charge` | Say why the charge is removed. Nothing was changed. | โปรดระบุเหตุผลที่นำค่าใช้จ่ายนี้ออก ยังไม่มีการเปลี่ยนแปลง |
| `OrderActions.refusal.not_found_unit_charge` | This vehicle is no longer in the fleet. | ไม่พบรถคันนี้ในรายการรถแล้ว |
| `OrderActions.deposit.oldestFirst` | Kept money pays the oldest open charge first. | เงินที่หักจะชำระค่าใช้จ่ายที่ค้างนานที่สุดก่อน |
| `OrderActions.revert.chargesStay` | Extra charges typed by staff stay on the order. Remove one under Charges if it no longer applies. | ค่าใช้จ่ายที่พนักงานเพิ่มไว้จะยังอยู่ในคำสั่งซื้อ หากไม่ต้องเรียกเก็บแล้ว ให้นำออกในรายการเรียกเก็บ |
| `OrderActions.step.unarchive.again` | Once nothing is owed, it is archived by itself again, {days, plural, one {# day} other {# days}} from now at the earliest. | เมื่อไม่มียอดค้าง ระบบจะเก็บถาวรให้อีกครั้งโดยอัตโนมัติ เร็วที่สุดใน {days, plural, other {# วัน}}นับจากนี้ |
| `OrderActions.history.event.add_staff_charge` | Extra charge added | เพิ่มค่าใช้จ่ายแล้ว |
| `OrderActions.history.event.void_staff_charge` | Extra charge removed | นำค่าใช้จ่ายออกแล้ว |
| `StaffCharges.add` | Add a charge | เพิ่มค่าใช้จ่าย |
| `StaffCharges.vehicle` | Which vehicle | รถคันไหน |
| `StaffCharges.outSince` | Out now, since {from} | อยู่กับลูกค้าตั้งแต่ {from} |
| `StaffCharges.wasOut` | {from} to {to} | {from} ถึง {to} |
| `StaffCharges.noPlate` | No plate, number {n} under Lines | ไม่มีทะเบียน คันที่ {n} ในรายการ |
| `StaffCharges.what` | What for | ค่าอะไร |
| `StaffCharges.reason.damage` | Damage | ความเสียหาย |
| `StaffCharges.reason.lost_item` | Lost item | ของหาย |
| `StaffCharges.reason.fuel` | Fuel | น้ำมัน |
| `StaffCharges.reason.cleaning` | Cleaning | ทำความสะอาด |
| `StaffCharges.reason.other` | Other | อื่น ๆ |
| `StaffCharges.amount` | Amount ({currency}) | จำนวนเงิน ({currency}) |
| `StaffCharges.note` | Note (optional) | หมายเหตุ (ไม่บังคับ) |
| `StaffCharges.noteNeeded` | Note (needed for Other) | หมายเหตุ (จำเป็นเมื่อเลือกอื่น ๆ) |
| `StaffCharges.explain` | This is added to what the customer owes. | ยอดนี้จะเพิ่มในยอดที่ลูกค้าต้องชำระ |
| `StaffCharges.confirm` | Save charge | บันทึกค่าใช้จ่าย |
| `StaffCharges.addedBy` | Added by {name}, {time} | เพิ่มโดย {name}, {time} |
| `StaffCharges.removed` | Removed | นำออกแล้ว |
| `StaffCharges.removedBy` | Removed by {name}, {time} | นำออกโดย {name}, {time} |
| `StaffCharges.keepFromDeposit` | Keep it from the deposit | หักจากเงินมัดจำ |
| `StaffCharges.hasMoney` | Money is on this charge. To remove it, an owner or a manager gives the money back first. | มีเงินชำระในรายการนี้แล้ว หากต้องการนำออก เจ้าของร้านหรือผู้จัดการต้องคืนเงินก่อน |
| `StaffCharges.remove` | Remove this charge | นำค่าใช้จ่ายนี้ออก |
| `StaffCharges.removeExplain` | The customer no longer owes it. It stays on the order as removed, with your name and the reason. | ลูกค้าไม่ต้องชำระยอดนี้อีก รายการจะยังแสดงในคำสั่งซื้อว่านำออกแล้ว พร้อมชื่อของคุณและเหตุผล |
| `StaffCharges.removeWhy` | Why is it removed? | นำออกเพราะอะไร |
| `StaffCharges.removeConfirm` | Remove charge | นำค่าใช้จ่ายออก |
| `StaffCharges.unit.reading` | Looking up whether the vehicle is out… | กำลังตรวจสอบว่ารถอยู่กับลูกค้าหรือไม่… |
| `StaffCharges.unit.out` | Out now, since {time} | อยู่กับลูกค้าตั้งแต่ {time} |
| `StaffCharges.unit.returned` | Came back {time} | คืนรถเมื่อ {time} |
| `StaffCharges.unit.notRead` | We couldn't look up whether the vehicle is out. Nothing was sent. | ตรวจสอบไม่ได้ว่ารถอยู่กับลูกค้าหรือไม่ ยังไม่มีการส่งข้อมูล |
| `StaffCharges.unit.notReadAgain` | We couldn't look up whether the vehicle is out. | ตรวจสอบไม่ได้ว่ารถอยู่กับลูกค้าหรือไม่ |
| `StaffCharges.unit.again` | Try again | ลองอีกครั้ง |
| `StaffCharges.unit.saved` | Saved | บันทึกแล้ว |

New help article (Claude's translation), mirroring the English one at the same path. It quotes `th.json` word for word, so a corrected line is corrected in the article too.

| Article (`docs/help/th/…`) | English original |
| --- | --- |
| `orders/add-an-extra-charge.md` | `docs/help/en/orders/add-an-extra-charge.md` |

New lines in Thai articles there already were.

| Article (`docs/help/th/…`) | New Thai |
| --- | --- |
| `orders/return-a-rental.md` | กล่องนี้ไม่คิดเงินจากทั้งสองอย่าง หากจะเรียกเก็บจากลูกค้า ให้เพิ่มค่าใช้จ่าย |
| `orders/security-deposit.md` | ถ้าเปิดจากปุ่ม หักจากเงินมัดจำ ของ ค่าใช้จ่ายเพิ่มเติม จะเริ่มที่ยอดที่ยังค้างของรายการนั้น |
| `orders/security-deposit.md` | เงินที่หักจะชำระค่าใช้จ่ายที่ค้างนานที่สุดก่อน |
| `orders/security-deposit.md` | ถ้ายังมียอดเหลือ ค่าใช้จ่ายเพิ่มเติมที่ยังไม่ได้ชำระยังมีปุ่ม หักจากเงินมัดจำ ซึ่งเปิดกล่องเดียวกัน |
| `team/what-each-role-can-do.md` | เพิ่มหรือนำ ค่าใช้จ่ายเพิ่มเติม ออกจากออเดอร์ (row of the table) |
| `team/what-each-role-can-do.md` | เพิ่มค่าใช้จ่ายจากการ์ดรถ (row of the table) |
| `maintenance/use-the-bike-card.md` | หน้าสำหรับมือถือที่ช่างได้เมื่อเปิดรถ มีรายการที่ถึงกำหนด งานที่ยังไม่เสร็จ ปุ่มใหญ่สี่ปุ่ม และปุ่มเพิ่มค่าใช้จ่าย |
| `maintenance/use-the-bike-card.md` | 5. เพิ่มค่าใช้จ่าย อยู่ใต้ปุ่มทั้งสี่: เรียกเก็บค่าความเสียหาย ของหาย น้ำมัน ค่าทำความสะอาด หรืออื่น ๆ จากลูกค้า ดู เพิ่มค่าใช้จ่าย รถที่ขายหรือปลดระวางแล้วไม่มีปุ่มนี้ |

## Sales reports: the screens, the Dashboard's sales and the help articles (24 Dec 2026)

Every line of the section `Reports` in `en.json` and `th.json`. A line used under several keys is listed once. Claude's translations: for Korn's check. Words chosen: ยอดขาย (sales), รายงาน (reports), เงินมัดจำ (deposit), ปิดยอด (cash close), เงินค้างชำระ (money owed), as on the Cash and order screens.

| Key | English | Thai |
| --- | --- | --- |
| `Reports.title`, `Reports.menu` | Reports | รายงาน |
| `Reports.card.failed` | This figure could not be read. | อ่านตัวเลขนี้ไม่ได้ |
| `Reports.tabs.sales`, `Reports.sales.total`, `Reports.byMethod.total`, `Reports.list.sales`, `Reports.csv.columns.sales` | Sales | ยอดขาย |
| `Reports.tabs.owed`, `Reports.owed.title` | Money owed | เงินค้างชำระ |
| `Reports.tabs.cash-out`, `Reports.cashOut.title`, `Reports.cashOut.total` | Cash paid out | เงินสดจ่ายออก |
| `Reports.tryAgain` | Try again | ลองอีกครั้ง |
| `Reports.trying` | Trying again… | กำลังลองอีกครั้ง… |
| `Reports.problem.failed` | These figures could not be read. Nothing is shown, because it might be wrong. | อ่านตัวเลขเหล่านี้ไม่ได้ จึงไม่แสดงตัวเลข เพราะอาจไม่ถูกต้อง |
| `Reports.problem.unavailable` | This report is not available yet. It arrives with the next update of this shop's data. | รายงานนี้ยังใช้งานไม่ได้ จะใช้ได้เมื่อข้อมูลของร้านได้รับการอัปเดตครั้งถัดไป |
| `Reports.problem.invalid` | This report can't be shown with these dates or filters. | แสดงรายงานตามวันที่หรือตัวกรองเหล่านี้ไม่ได้ |
| `Reports.problem.not_allowed` | Only owners and managers can see the reports. | เฉพาะเจ้าของร้านและผู้จัดการเท่านั้นที่ดูรายงานได้ |
| `Reports.problem.not_found` | That location is not one of this shop's. | ไม่พบสาขานี้ในร้านนี้ |
| `Reports.problem.remainder` | The comparison with the cash close could not be made for this day, so no figure is shown. | เทียบกับการปิดยอดเงินสดของวันนี้ไม่ได้ จึงไม่แสดงตัวเลข |
| `Reports.problem.filter` | The address of this page has a filter that can't be read, so nothing is shown. | ที่อยู่ของหน้านี้มีตัวกรองที่อ่านไม่ได้ จึงไม่แสดงตัวเลข |
| `Reports.problem.clear` | Show all of today | แสดงทั้งหมดของวันนี้ |
| `Reports.problem.clearOwed` | Show the whole shop | แสดงทั้งร้าน |
| `Reports.period.label` | Period | ช่วงเวลา |
| `Reports.period.today` | Today | วันนี้ |
| `Reports.period.week` | This week | สัปดาห์นี้ |
| `Reports.period.month` | This month | เดือนนี้ |
| `Reports.period.year` | This year | ปีนี้ |
| `Reports.period.own` | Select dates | เลือกวันที่ |
| `Reports.period.range` | {from} to {to} | {from} ถึง {to} |
| `Reports.period.unfinished.today`, `Reports.compare.note.today` | not finished: today is still running | ยังไม่ครบ: วันนี้ยังไม่จบ |
| `Reports.period.unfinished.elsewhere`, `Reports.compare.note.elsewhere` | not finished: the last day is still running at one of the locations | ยังไม่ครบ: วันสุดท้ายยังไม่จบในบางสาขา |
| `Reports.period.unfinished.ahead`, `Reports.compare.note.ahead` | not finished: it ends after today | ยังไม่ครบ: สิ้นสุดหลังวันนี้ |
| `Reports.period.withNote` | {range}, {note} | {range} {note} |
| `Reports.period.from` | First day | วันแรก |
| `Reports.period.to` | Last day | วันสุดท้าย |
| `Reports.period.show`, `Reports.filters.apply` | Show | แสดง |
| `Reports.period.problem.missing` | Choose the first and the last day. | เลือกวันแรกและวันสุดท้าย |
| `Reports.period.problem.invalid` | One of the dates is not a date this report can show. | มีวันที่ที่รายงานนี้แสดงไม่ได้ |
| `Reports.period.problem.order` | The last day is before the first day. | วันสุดท้ายอยู่ก่อนวันแรก |
| `Reports.period.problem.tooLong` | Choose 366 days at most. | เลือกได้ไม่เกิน 366 วัน |
| `Reports.compare.with` | Compared with {range} | เทียบกับ {range} |
| `Reports.compare.note.wholeDay` | with the whole of {day} | รวม {day} ทั้งวัน |
| `Reports.compare.note.wholeDays` | with all of its days | ครบทุกวัน |
| `Reports.compare.change` | Change | เปลี่ยนแปลง |
| `Reports.compare.plus` | +{amount} | +{amount} |
| `Reports.compare.percent` | {amount} ({percent}) | {amount} ({percent}) |
| `Reports.filters.open` | Filters | ตัวกรอง |
| `Reports.filters.count` | Filters ({count}) | ตัวกรอง ({count}) |
| `Reports.filters.place`, `Reports.csv.columns.place` | Location | สาขา |
| `Reports.filters.anyPlace` | All locations | ทุกสาขา |
| `Reports.filters.method`, `Reports.csv.columns.method` | Method | วิธีชำระเงิน |
| `Reports.filters.anyMethod` | All methods | ทุกวิธี |
| `Reports.filters.who`, `Reports.csv.columns.who` | Recorded by | บันทึกโดย |
| `Reports.filters.anyone` | Everyone | ทุกคน |
| `Reports.filters.noPeople` | The team list could not be read, so this filter can't be chosen now. | อ่านรายชื่อทีมไม่ได้ จึงเลือกตัวกรองนี้ไม่ได้ในขณะนี้ |
| `Reports.filters.clear` | Clear filters | ล้างตัวกรอง |
| `Reports.filters.on` | Filtered: {filters}. This is not the whole of the shop's sales. | กรองตาม: {filters} ตัวเลขนี้ไม่ใช่ยอดขายทั้งหมดของร้าน |
| `Reports.filters.onOwed` | Filtered: {filters}. This is not the whole shop. | กรองตาม: {filters} ตัวเลขนี้ไม่ใช่ของทั้งร้าน |
| `Reports.filters.recordedBy` | recorded by {who} | บันทึกโดย {who} |
| `Reports.filters.someone` | someone who is not in the team list | ผู้ที่ไม่อยู่ในรายชื่อทีม |
| `Reports.filters.methodNote` | Rows without a method are left out: deposits the shop kept, money taken back or returned by the bank, and credit written off. | ไม่รวมรายการที่ไม่มีวิธีชำระเงิน ได้แก่ เงินมัดจำที่ร้านเก็บไว้ เงินที่ธนาคารดึงกลับหรือส่งคืน และเครดิตที่ตัดทิ้ง |
| `Reports.method.cash` | Cash | เงินสด |
| `Reports.method.transfer` | Transfer | โอนเงิน |
| `Reports.method.card` | Card (online) | บัตร (ออนไลน์) |
| `Reports.method.promptpay` | PromptPay | พร้อมเพย์ |
| `Reports.method.deposit` | From a deposit | หักจากเงินมัดจำ |
| `Reports.method.other`, `Reports.cashOut.kind.other` | Other | อื่น ๆ |
| `Reports.method.none` | No method | ไม่ระบุวิธี |
| `Reports.sales.help` | Money received for rentals, less money given back, on the day it moved. VAT is included. Deposits are not sales. | เงินที่ได้รับจากการเช่า หักเงินที่คืนลูกค้า นับในวันที่รับหรือคืนเงิน รวม VAT แล้ว เงินมัดจำไม่ใช่ยอดขาย |
| `Reports.sales.vat` | VAT in it | VAT ในยอดนี้ |
| `Reports.sales.beforeVat`, `Reports.csv.columns.beforeVat` | Before VAT | ก่อน VAT |
| `Reports.sales.ordersPaid` | Orders that paid | ออเดอร์ที่ชำระเงิน |
| `Reports.byMethod.title` | By method | ตามวิธีชำระเงิน |
| `Reports.byMethod.none` | No payment and no refund in this period. | ไม่มีการชำระเงินหรือคืนเงินในช่วงนี้ |
| `Reports.byMethod.moved` | Received {received} · Refunded {refunded} | รับ {received} · คืน {refunded} |
| `Reports.byMethod.fromDeposits` | Kept from deposits | หักจากเงินมัดจำ |
| `Reports.byMethod.fromHolds` | Kept from card holds | หักจากวงเงินบัตรที่กันไว้ |
| `Reports.byMethod.bank` | Taken back or returned by the bank | ธนาคารดึงกลับหรือส่งคืน |
| `Reports.byMethod.bankMoved` | Taken back {taken} · Returned {returned} | ดึงกลับ {taken} · ส่งคืน {returned} |
| `Reports.deposits.title` | Deposits, not sales | เงินมัดจำ ไม่ใช่ยอดขาย |
| `Reports.deposits.taken` | Taken | รับมัดจำ |
| `Reports.deposits.given_back` | Given back | คืนมัดจำ |
| `Reports.deposits.returned` | Returned by the bank | ธนาคารส่งคืน |
| `Reports.deposits.kept` | Kept by the shop | ร้านเก็บไว้ |
| `Reports.deposits.moved` | Taken {taken} · Given back {back} | รับ {taken} · คืน {back} |
| `Reports.other.title` | Beside the sales | นอกเหนือจากยอดขาย |
| `Reports.other.credit`, `Reports.list.credit`, `Reports.csv.columns.credit` | Credit kept | เครดิตที่ร้านเก็บไว้ |
| `Reports.other.creditHelp` | Credit of customers that was written off. Its money was already counted as a sale when it was paid. | เครดิตของลูกค้าที่ตัดทิ้ง เงินส่วนนี้นับเป็นยอดขายแล้วในวันที่ชำระ |
| `Reports.other.tax`, `Reports.list.tax`, `Reports.line.tax_withheld`, `Reports.csv.columns.tax` | Tax withheld | ภาษีหัก ณ ที่จ่าย |
| `Reports.other.taxHelp` | Kept back by a company for the tax office. Not money received. | บริษัทหักไว้เพื่อนำส่งสรรพากร ไม่ใช่เงินที่ร้านได้รับ |
| `Reports.days.title`, `Reports.cashOut.byDay` | Day by day | รายวัน |
| `Reports.days.months` | Month by month | รายเดือน |
| `Reports.days.none` | Nothing was recorded in this period. | ไม่มีรายการในช่วงนี้ |
| `Reports.days.leftOut` | Days with nothing recorded are left out. | ไม่แสดงวันที่ไม่มีรายการ |
| `Reports.days.leftOutMonths` | Months with nothing recorded are left out. | ไม่แสดงเดือนที่ไม่มีรายการ |
| `Reports.days.rows` | {count, plural, one {# row} other {# rows}} | {count, plural, other {# รายการ}} |
| `Reports.cash.title` | Compare with the cash close | เทียบกับการปิดยอดเงินสด |
| `Reports.cash.oneDay` | Open one day to compare its cash with the cash close. | เปิดดูทีละวันเพื่อเทียบเงินสดกับการปิดยอด |
| `Reports.cash.place` | Location to compare | สาขาที่ต้องการเทียบ |
| `Reports.cash.about` | {place}, {day} | {place} {day} |
| `Reports.cash.sales` | Cash from sales | เงินสดจากยอดขาย |
| `Reports.cash.deposits` | Cash deposits | เงินมัดจำเป็นเงินสด |
| `Reports.cash.page` | This report | รายงานนี้ |
| `Reports.cash.close` | The cash close | การปิดยอดเงินสด |
| `Reports.cash.difference` | Difference | ส่วนต่าง |
| `Reports.cash.noClose` | This day has not been closed. | วันนี้ยังไม่ได้ปิดยอด |
| `Reports.cash.same` | The two agree. | ยอดตรงกัน |
| `Reports.cash.openClose` | Open this close | เปิดการปิดยอดนี้ |
| `Reports.cash.never` | Opening float, cash paid out, cash collected, cash taken out at closing and the counted difference are not part of this comparison. | การเทียบนี้ไม่รวมเงินทอนตั้งต้น เงินสดจ่ายออก เงินสดที่เก็บออกไป เงินที่นำออกตอนปิดยอด และส่วนต่างจากการนับเงิน |
| `Reports.cash.rows` | {count, plural, one {Show # payment} other {Show # payments}} | {count, plural, other {แสดง # รายการ}} |
| `Reports.cash.order`, `Reports.list.order` | Order #{number} | ออเดอร์ #{number} |
| `Reports.cash.sentence.before_first_close` | {amount} is from before the first close. No close counts it. | {amount} มาจากก่อนการปิดยอดครั้งแรก การปิดยอดจะไม่นับยอดนี้ |
| `Reports.cash.sentence.not_counted_next` | {amount} is not counted yet. The next close counts it. | {amount} ยังไม่ได้นับ การปิดยอดครั้งถัดไปจะนับยอดนี้ |
| `Reports.cash.sentence.not_counted_on` | {amount} is not counted yet. A close on or after {day} counts it. | {amount} ยังไม่ได้นับ การปิดยอดในวันที่ {day} หรือหลังจากนั้นจะนับยอดนี้ |
| `Reports.cash.sentence.not_counted_today` | {amount} is not counted yet. It is counted only if the first close is made today. | {amount} ยังไม่ได้นับ จะนับก็ต่อเมื่อปิดยอดครั้งแรกภายในวันนี้ |
| `Reports.cash.sentence.not_counted_by` | {amount} is not counted yet. It is counted only if the first close is made by {day}, and then by a close on or after that day. | {amount} ยังไม่ได้นับ จะนับก็ต่อเมื่อปิดยอดครั้งแรกภายในวันที่ {day} แล้วจะนับในการปิดยอดของวันนั้นหรือหลังจากนั้น |
| `Reports.cash.sentence.counted_in_other_close` | {amount} was counted in the close of {day}, {place}. | {amount} นับไปแล้วในการปิดยอดของวันที่ {day} สาขา{place} |
| `Reports.cash.sentence.also_from_other_day` | This close also counted {amount} from {day}. | การปิดยอดนี้นับรวม {amount} ของวันที่ {day} ด้วย |
| `Reports.cash.sentence.also_from_other_place` | This close also counted {amount}. It now belongs to {place}. | การปิดยอดนี้นับรวม {amount} ด้วย ตอนนี้ยอดนี้เป็นของสาขา{place} |
| `Reports.list.title` | Every payment | รายการทั้งหมด |
| `Reports.list.only` | Only payments received from {from} to {to}. | เฉพาะรายการที่รับเงินตั้งแต่ {from} ถึง {to} |
| `Reports.list.onlyDay` | Only payments received on {day}. | เฉพาะรายการที่รับเงินวันที่ {day} |
| `Reports.list.none` | No payments in this period. | ไม่มีรายการในช่วงนี้ |
| `Reports.list.noCustomer` | No customer | ไม่มีลูกค้า |
| `Reports.list.notASale` | not a sale | ไม่ใช่ยอดขาย |
| `Reports.list.entered` | Entered {day} | บันทึกเมื่อ {day} |
| `Reports.list.shown` | {shown} of {count} shown | แสดง {shown} จาก {count} รายการ |
| `Reports.list.more` | Show 50 more | แสดงอีก 50 รายการ |
| `Reports.list.loading` | Loading… | กำลังโหลด… |
| `Reports.list.moreFailed` | The next rows could not be read. The rows above are still right. | อ่านรายการถัดไปไม่ได้ รายการด้านบนยังถูกต้อง |
| `Reports.list.noAnswer` | No answer came in time. The rows above are still right. Try again. | ไม่ได้รับคำตอบภายในเวลาที่กำหนด รายการด้านบนยังถูกต้อง กรุณาลองอีกครั้ง |
| `Reports.list.changed` | The figures changed while this list was read. Refresh the page. | ตัวเลขมีการเปลี่ยนแปลงระหว่างที่อ่านรายการ รีเฟรชหน้านี้ |
| `Reports.list.sums` | All {count, plural, one {# row} other {# rows}} of this period | รวมทั้ง {count, plural, other {# รายการ}} ของช่วงนี้ |
| `Reports.list.sumsHelp` | Separate sums. Only Sales is the total at the top. | ผลรวมแต่ละยอดแยกกัน เฉพาะยอดขายเท่านั้นที่ตรงกับยอดด้านบน |
| `Reports.list.noSums` | The sums could not be read. | อ่านผลรวมไม่ได้ |
| `Reports.list.deposits`, `Reports.csv.columns.deposits` | Deposits | เงินมัดจำ |
| `Reports.list.depositsWithout` | Without deposits the shop kept or the bank returned. | ไม่รวมเงินมัดจำที่ร้านเก็บไว้หรือที่ธนาคารส่งคืน |
| `Reports.line.payment` | Payment | ชำระเงิน |
| `Reports.line.kept_from_deposit` | Kept from the deposit | หักจากเงินมัดจำ |
| `Reports.line.kept_from_hold` | Kept from the card hold | หักจากวงเงินบัตรที่กันไว้ |
| `Reports.line.refund` | Refund | คืนเงิน |
| `Reports.line.chargeback` | Taken back by the bank | ธนาคารดึงเงินกลับ |
| `Reports.line.refund_returned` | Refund that came back | เงินคืนที่ถูกส่งกลับมา |
| `Reports.line.chargeback_returned` | Returned by the bank | ธนาคารส่งเงินคืน |
| `Reports.line.deposit_taken` | Deposit taken | รับเงินมัดจำ |
| `Reports.line.deposit_given_back` | Deposit given back | คืนเงินมัดจำ |
| `Reports.line.deposit_returned` | Deposit that came back | เงินมัดจำที่ถูกส่งกลับมา |
| `Reports.line.deposit_kept` | Taken out of the deposit | ตัดออกจากเงินมัดจำ |
| `Reports.line.credit_written_off` | Credit written off | ตัดเครดิตทิ้ง |
| `Reports.line.write_off_reversed` | Write-off undone | ยกเลิกการตัดเครดิต |
| `Reports.csv.button` | Download CSV | ดาวน์โหลด CSV |
| `Reports.csv.working` | Making the file… | กำลังสร้างไฟล์… |
| `Reports.csv.done` | The file is complete: {count, plural, one {# row} other {# rows}}. | ไฟล์ครบถ้วน: {count, plural, other {# รายการ}} |
| `Reports.csv.changed` | The figures changed. Try again. | ตัวเลขมีการเปลี่ยนแปลง กรุณาลองอีกครั้ง |
| `Reports.csv.failed` | The file could not be made. Nothing was downloaded. Try again. Choose a shorter period if it fails again. | สร้างไฟล์ไม่ได้ ยังไม่มีการดาวน์โหลด กรุณาลองอีกครั้ง ถ้ายังไม่ได้ ให้เลือกช่วงเวลาให้สั้นลง |
| `Reports.csv.noAnswer` | No answer came in time. Nothing was downloaded. Try again. Choose a shorter period if it happens again. | ไม่ได้รับคำตอบภายในเวลาที่กำหนด ยังไม่มีการดาวน์โหลด กรุณาลองอีกครั้ง ถ้ายังไม่ได้ ให้เลือกช่วงเวลาให้สั้นลง |
| `Reports.csv.not_allowed` | Only owners and managers of this shop can download this. Nothing was downloaded. | เฉพาะเจ้าของร้านและผู้จัดการของร้านนี้เท่านั้นที่ดาวน์โหลดได้ ยังไม่มีการดาวน์โหลด |
| `Reports.csv.signIn` | Please sign in again. Nothing was downloaded. | กรุณาเข้าสู่ระบบอีกครั้ง ยังไม่มีการดาวน์โหลด |
| `Reports.csv.columns.date` | Date | วันที่ |
| `Reports.csv.columns.time` | Time | เวลา |
| `Reports.csv.columns.zone` | Time zone | เขตเวลา |
| `Reports.csv.columns.order` | Order number | เลขออเดอร์ |
| `Reports.csv.columns.line` | What it was | รายการ |
| `Reports.csv.columns.vat` | VAT | VAT |
| `Reports.csv.columns.currency` | Currency | สกุลเงิน |
| `Reports.csv.columns.entered` | Entered on | วันที่บันทึก |
| `Reports.owed.intro` | What customers still have to pay, and what the shop holds of theirs. | เงินที่ลูกค้ายังต้องชำระ และเงินของลูกค้าที่ร้านถืออยู่ |
| `Reports.owed.asOf` | As of {when} | ข้อมูล ณ {when} |
| `Reports.owed.customersOwe` | Customers owe | ลูกค้าค้างชำระ |
| `Reports.owed.shopHolds` | The shop holds | ร้านถืออยู่ |
| `Reports.owed.due_now` | Due now | ต้องชำระตอนนี้ |
| `Reports.owed.due_later` | Due later | ชำระภายหลัง |
| `Reports.owed.credit` | Credit of customers | เครดิตของลูกค้า |
| `Reports.owed.deposits_held` | Deposits held | เงินมัดจำที่ถืออยู่ |
| `Reports.owed.orders` | {count, plural, one {# order} other {# orders}} | {count, plural, other {# ออเดอร์}} |
| `Reports.owed.holds` | An order on hold counts as due until its hold runs out. Drafts and requests nobody has answered owe nothing. Credit and deposits are of every order, canceled ones too. | ออเดอร์ที่จองชั่วคราวนับเป็นยอดที่ต้องชำระจนกว่าจะหมดเวลา ร่างและคำขอที่ยังไม่ได้ตอบไม่มียอดค้าง เครดิตและเงินมัดจำรวมทุกออเดอร์ รวมถึงที่ยกเลิกแล้ว |
| `Reports.owed.list` | Orders | ออเดอร์ |
| `Reports.owed.none` | No order owes anything, and the shop holds no credit or deposit. | ไม่มีออเดอร์ค้างชำระ และร้านไม่ได้ถือเครดิตหรือเงินมัดจำ |
| `Reports.owed.noneHere` | There are no orders on this page of the list. | ไม่มีออเดอร์ในหน้านี้ของรายการ |
| `Reports.owed.first` | Back to the first page | กลับไปหน้าแรก |
| `Reports.owed.since` | since {day} | ตั้งแต่ {day} |
| `Reports.owed.next` | next on {day} | ครั้งถัดไป {day} |
| `Reports.owed.page` | Page {page} of {pages} | หน้า {page} จาก {pages} |
| `Reports.owed.older` | Next page | หน้าถัดไป |
| `Reports.owed.newer` | Previous page | หน้าก่อนหน้า |
| `Reports.owed.pages` | Pages | หน้า |
| `Reports.cashOut.intro` | Cash taken from the drawer to pay for something. Entries that were voided are left out. | เงินสดจากลิ้นชักที่ใช้จ่ายค่าของหรือบริการ ไม่รวมรายการที่ยกเลิก |
| `Reports.cashOut.count` | {count, plural, one {# entry} other {# entries}} | {count, plural, other {# รายการ}} |
| `Reports.cashOut.byKind` | By kind | ตามประเภท |
| `Reports.cashOut.none` | No cash was paid out in this period. | ไม่มีเงินสดจ่ายออกในช่วงนี้ |
| `Reports.cashOut.note` | Only cash from the drawer. The same bill may also be typed as a repair's cost, so never take this off a profit. | เฉพาะเงินสดจากลิ้นชัก บิลเดียวกันอาจถูกใส่เป็นค่าซ่อมด้วย จึงห้ามนำยอดนี้ไปหักจากกำไร |
| `Reports.cashOut.kind.fuel` | Fuel | น้ำมัน |
| `Reports.cashOut.kind.parts` | Parts | อะไหล่ |
| `Reports.cashOut.kind.supplies` | Supplies | ของใช้ |
| `Reports.cashOut.kind.repair` | Repair | ค่าซ่อม |
| `Reports.cashOut.kind.delivery` | Delivery | ค่าส่ง |
| `Reports.cashOut.kind.unknown` | Another kind | ประเภทอื่น |

A row whose money went to an extra charge puts together words from other sections, `OrderPage.chargeName.staff_charge` and `StaffCharges.reason.*`: "ชำระเงิน · ค่าใช้จ่ายเพิ่มเติม (ความเสียหาย)".

New Thai help articles (Claude's translations), each mirroring the English one at the same path. They quote `th.json` word for word (`apps/platform/tests/report-help.test.ts`), so a corrected line is corrected in the article too.

| Article (`docs/help/th/…`) | English original |
| --- | --- |
| `reports/read-the-sales-page.md` | `docs/help/en/reports/read-the-sales-page.md` |
| `reports/compare-with-the-cash-close.md` | `docs/help/en/reports/compare-with-the-cash-close.md` |
| `reports/download-sales-as-csv.md` | `docs/help/en/reports/download-sales-as-csv.md` |
| `reports/money-owed.md` | `docs/help/en/reports/money-owed.md` |
| `reports/cash-paid-out.md` | `docs/help/en/reports/cash-paid-out.md` |
| `team/what-each-role-can-do.md` (one new row, **รายงาน**) | `docs/help/en/team/what-each-role-can-do.md` |

## Settings › Agreement: the page where the shop writes its rental agreement (24 Dec 2026)

Written by Claude, waiting for Korn. "สัญญาเช่า" is the rental agreement, "ความคุ้มครอง" the cover (the shop's own damage cover, not an insurance policy).

| Key | English | Thai |
| --- | --- | --- |
| `Settings.nav.agreement` | Agreement | สัญญาเช่า |
| `Settings.agreement.title` | Agreement | สัญญาเช่า |
| `Settings.agreement.intro` | The rental agreement your customers will read and sign. | สัญญาเช่าที่ลูกค้าของคุณจะอ่านและเซ็น |
| `Settings.agreement.notUsedYet` | You can prepare the agreement here. It is not used yet: customers can't see or sign it until their page is ready. | คุณเตรียมสัญญาไว้ที่นี่ได้ แต่ตอนนี้ยังไม่ใช้งานจริง ลูกค้าจะยังไม่เห็นและยังเซ็นไม่ได้จนกว่าหน้าสำหรับลูกค้าจะพร้อม |
| `Settings.agreement.languages.legend` | Language | ภาษา |
| `Settings.agreement.languages.help` | One language is enough. If you write both, customers choose which one to read. | เขียนภาษาเดียวก็พอ ถ้าเขียนทั้งสองภาษา ลูกค้าจะเลือกได้ว่าจะอ่านภาษาไหน |
| `Settings.agreement.languages.written` | written | เขียนแล้ว |
| `Settings.agreement.languages.empty` | empty | ว่าง |
| `Settings.agreement.language.en` | English | ภาษาอังกฤษ |
| `Settings.agreement.language.th` | Thai | ภาษาไทย |
| `Settings.agreement.signs.label` | How to type it | วิธีพิมพ์ |
| `Settings.agreement.signs.heading` | <sign># Fuel</sign> a heading | <sign># น้ำมัน</sign> หัวข้อ |
| `Settings.agreement.signs.bullet` | <sign>- Helmet</sign> a bullet | <sign>- หมวก</sign> รายการ |
| `Settings.agreement.signs.number` | <sign>1. Fuel</sign> a numbered line, with a space after the number; <sign>4.2</sign> and <sign>a)</sign> work too | <sign>1. น้ำมัน</sign> รายการมีเลข เว้นวรรคหลังเลขข้อ ใช้ <sign>4.2</sign> และ <sign>ก)</sign> ได้ด้วย |
| `Settings.agreement.signs.deeper` | <sign>  - Helmet</sign> two spaces in front: one level deeper | <sign>  - หมวก</sign> เว้นวรรคสองครั้งหน้าบรรทัด: ย่อยลงอีกหนึ่งระดับ |
| `Settings.agreement.signs.bold` | <sign>**Helmet**</sign> bold | <sign>**หมวก**</sign> ตัวหนา |
| `Settings.agreement.signs.paragraph` | Leave an empty line between paragraphs. | เว้นบรรทัดว่างระหว่างย่อหน้า |
| `Settings.agreement.signs.only` | These signs work only in Terms and Privacy notice. | เครื่องหมายเหล่านี้ใช้ได้เฉพาะในข้อกำหนดและประกาศความเป็นส่วนตัว |
| `Settings.agreement.look` | Finished look | หน้าตาเมื่อเสร็จ |
| `Settings.agreement.lookEmpty` | Your text appears here as customers will see it. | ข้อความของคุณจะแสดงที่นี่แบบที่ลูกค้าจะเห็น |
| `Settings.agreement.struck` | The pasted text had struck-through passages. Please check them: they are in the text now. | ข้อความที่วางมีส่วนที่ขีดฆ่าไว้ โปรดตรวจสอบ เพราะตอนนี้ส่วนนั้นอยู่ในข้อความแล้ว |
| `Settings.agreement.terms.title` | Terms | ข้อกำหนด |
| `Settings.agreement.terms.intro` | Type or paste your text. A paste keeps the words, the paragraphs and the typed numbers; colours, sizes, bold and pictures are left out, and tables lose their columns. | พิมพ์หรือวางข้อความของคุณ เมื่อวางจะเก็บเฉพาะคำ ย่อหน้า และเลขข้อที่พิมพ์ไว้ ส่วนสี ขนาด ตัวหนา และรูปภาพจะไม่ถูกเก็บ และตารางจะไม่มีคอลัมน์ |
| `Settings.agreement.terms.box` | Your terms | ข้อกำหนดของคุณ |
| `Settings.agreement.terms.placeholder` | # First heading<br>Your text | # หัวข้อแรก<br>ข้อความของคุณ |
| `Settings.agreement.ticks.title` | Tick boxes | ช่องให้ติ๊ก |
| `Settings.agreement.ticks.intro` | Up to five sentences the customer must tick before signing, in your words. Leave a box empty if you don't need it. | ข้อความไม่เกินห้าข้อที่ลูกค้าต้องติ๊กก่อนเซ็น เขียนด้วยคำของคุณเอง ช่องไหนไม่ใช้ให้เว้นว่าง |
| `Settings.agreement.ticks.box` | Tick box {number} | ช่องที่ {number} |
| `Settings.agreement.question.title` | Cover question | คำถามเรื่องความคุ้มครอง |
| `Settings.agreement.question.intro` | One question with two answers, in your words. The customer must choose one. Leave all three empty for no question. | หนึ่งคำถามกับสองคำตอบ เขียนด้วยคำของคุณเอง ลูกค้าต้องเลือกหนึ่งคำตอบ ถ้าไม่ต้องการคำถามให้เว้นว่างทั้งสามช่อง |
| `Settings.agreement.question.ask` | Question | คำถาม |
| `Settings.agreement.question.yes` | Answer that counts as Yes | คำตอบที่นับเป็น “ใช่” |
| `Settings.agreement.question.yesHelp` | Staff will see: “Cover: Yes”. | พนักงานจะเห็นว่า “ความคุ้มครอง: ใช่” |
| `Settings.agreement.question.no` | Answer that counts as No | คำตอบที่นับเป็น “ไม่” |
| `Settings.agreement.question.noHelp` | Staff will see: “Cover: No”. | พนักงานจะเห็นว่า “ความคุ้มครอง: ไม่” |
| `Settings.agreement.notice.title` | Privacy notice | ประกาศความเป็นส่วนตัว |
| `Settings.agreement.notice.intro` | What you do with the customer's details. It will stand above the boxes the customer fills in. | คุณทำอะไรกับข้อมูลของลูกค้า ข้อความนี้จะอยู่เหนือช่องที่ลูกค้ากรอก |
| `Settings.agreement.notice.box` | Your privacy notice | ประกาศความเป็นส่วนตัวของคุณ |
| `Settings.agreement.notice.placeholder` | Your text | ข้อความของคุณ |
| `Settings.agreement.notice.missing` | There is no privacy notice yet ({languages}). Please add one before customers sign. | ยังไม่มีประกาศความเป็นส่วนตัว ({languages}) โปรดเพิ่มก่อนให้ลูกค้าเซ็น |
| `Settings.agreement.saveHelp` | Save makes a new version. Older versions are kept and never change. | การบันทึกจะสร้างเวอร์ชันใหม่ เวอร์ชันเก่าจะถูกเก็บไว้และไม่เปลี่ยนแปลง |
| `Settings.agreement.saved` | Saved as version {version}. | บันทึกเป็นเวอร์ชัน {version} แล้ว |
| `Settings.agreement.version` | Version {version} is saved. | เวอร์ชันที่บันทึกไว้คือ {version} |
| `Settings.agreement.noVersion` | Nothing is saved yet. | ยังไม่มีการบันทึก |
| `Settings.agreement.errors.noTerms` | Write the terms in this language, or empty its other boxes. | เขียนข้อกำหนดในภาษานี้ หรือลบข้อความในช่องอื่นของภาษานี้ออก |
| `Settings.agreement.errors.noQuestion` | Write the question, or empty both answers. | เขียนคำถาม หรือลบคำตอบทั้งสองออก |
| `Settings.agreement.errors.noAnswer` | A question needs both answers. Write this one. | คำถามต้องมีคำตอบทั้งสอง โปรดเขียนคำตอบนี้ |
| `Settings.agreement.errors.tooLong` | This is too long. The most is {most, number} letters. | ข้อความยาวเกินไป ใส่ได้ไม่เกิน {most, number} ตัวอักษร |
| `Settings.agreement.errors.marks` | Line {line}: too many marks on one letter to print. | บรรทัด {line}: มีสระหรือวรรณยุกต์บนตัวอักษรเดียวมากเกินกว่าจะพิมพ์ได้ |
| `Settings.agreement.errors.lettersInLine` | Line {line}: {letters} can't be printed. | บรรทัด {line}: พิมพ์ {letters} ไม่ได้ |
| `Settings.agreement.errors.letters` | {letters} can't be printed. | พิมพ์ {letters} ไม่ได้ |
| `Settings.agreement.errors.otherTicks` | {other} has a sentence in this box. Write it in this language too, or empty both. | {other}มีข้อความในช่องนี้ โปรดเขียนในภาษานี้ด้วย หรือเว้นว่างทั้งสองภาษา |
| `Settings.agreement.errors.otherQuestion` | {other} has a cover question. Write it in this language too, or leave it out of both. | {other}มีคำถามเรื่องความคุ้มครอง โปรดเขียนในภาษานี้ด้วย หรือไม่ใส่ทั้งสองภาษา |
| `Settings.agreement.errors.check` | {count, plural, one {Not saved. Please check the marked place.} other {Not saved. Please check the # marked places.}} | {count, plural, other {ยังไม่ได้บันทึก โปรดตรวจสอบจุดที่ทำเครื่องหมายไว้ # จุด}} |
| `Settings.agreement.errors.stale` | Not saved: version {version} was saved meanwhile. Nothing was overwritten, and your text is still here. Open the saved version beside it and copy over what you need. | ยังไม่ได้บันทึก เพราะมีการบันทึกเวอร์ชัน {version} ในระหว่างนั้น ไม่มีอะไรถูกเขียนทับ และข้อความของคุณยังอยู่ที่นี่ เปิดเวอร์ชันที่บันทึกไว้ข้างกันแล้วคัดลอกส่วนที่ต้องการ |
| `Settings.agreement.errors.staleOpen` | Open the saved version | เปิดเวอร์ชันที่บันทึกไว้ |
| `Settings.agreement.errors.not_allowed` | Only an owner or a manager can save the agreement. | เฉพาะเจ้าของหรือผู้จัดการเท่านั้นที่บันทึกสัญญาได้ |
| `Settings.agreement.errors.try_again` | Someone else is saving at the same moment. Nothing was saved: try again. | มีคนอื่นกำลังบันทึกในเวลาเดียวกัน ยังไม่ได้บันทึกอะไร โปรดลองอีกครั้ง |
| `Settings.agreement.errors.failed` | Could not save. Nothing was changed: try again. | บันทึกไม่สำเร็จ ไม่มีอะไรเปลี่ยนแปลง โปรดลองอีกครั้ง |
| `Settings.agreement.errors.signed_out` | Your sign-in has ended, so nothing was saved. Your text is still here. Please sign in again in another tab, then press Save. | การเข้าสู่ระบบของคุณสิ้นสุดแล้ว จึงยังไม่ได้บันทึกอะไร ข้อความของคุณยังอยู่ที่นี่ โปรดเข้าสู่ระบบอีกครั้งในแท็บอื่น แล้วกดบันทึก |
| `Settings.agreement.errors.no_answer` | No answer came back, so it may have been saved. Your text is still here: press Save again. It won't be saved twice. If that doesn't help, please sign in again in another tab, then press Save. | ไม่ได้รับคำตอบกลับมา จึงอาจบันทึกไปแล้ว ข้อความของคุณยังอยู่ที่นี่ กดบันทึกอีกครั้งได้ จะไม่บันทึกซ้ำ ถ้ายังไม่ได้ โปรดเข้าสู่ระบบอีกครั้งในแท็บอื่น แล้วกดบันทึก |

## Add customer on the order page (24 Dec 2026)

New Thai in `apps/platform/messages/th.json`, a draft for Korn. The search and the new-customer form are New order's, unchanged.

| Key | English | Thai |
| --- | --- | --- |
| `AddCustomer.open` | Add customer | เพิ่มลูกค้า |
| `AddCustomer.help` | A customer is needed before pickup. | ต้องมีลูกค้าก่อนรับรถ |
| `AddCustomer.pickup` | This order has no customer yet, so it can't be picked up. Add the customer here, then press Pick up again. | ออเดอร์นี้ยังไม่มีลูกค้า จึงยังรับรถไม่ได้ เพิ่มลูกค้าที่นี่ แล้วกดรับรถอีกครั้ง |
| `AddCustomer.confirm` | Add to this order | เพิ่มในออเดอร์นี้ |
| `AddCustomer.there` | This order already has a customer: {name}. They were added in the meantime. Nothing was changed. | ออเดอร์นี้มีลูกค้าอยู่แล้ว: {name} ซึ่งถูกเพิ่มเข้ามาในระหว่างนั้น ไม่มีการเปลี่ยนแปลงใด ๆ |
| `AddCustomer.thereUnread` | This order already has a customer. They were added in the meantime. Nothing was changed. | ออเดอร์นี้มีลูกค้าอยู่แล้ว ซึ่งถูกเพิ่มเข้ามาในระหว่างนั้น ไม่มีการเปลี่ยนแปลงใด ๆ |
| `AddCustomer.saved` | It was saved: {name} is on this order. | บันทึกแล้ว: {name} อยู่ในออเดอร์นี้ |
| `AddCustomer.closed` | This order was canceled or archived in the meantime, so no customer can be added. Nothing was saved. | ออเดอร์นี้ถูกยกเลิกหรือเก็บเข้าคลังในระหว่างนั้น จึงเพิ่มลูกค้าไม่ได้ ยังไม่มีการบันทึก |
| `AddCustomer.noAnswer` | No answer came back. The customer may have been added: look at the order. Pressing again never adds them twice. | ไม่ได้รับคำตอบกลับ ลูกค้าอาจถูกเพิ่มแล้ว โปรดดูในออเดอร์ การกดอีกครั้งจะไม่เพิ่มซ้ำ |
| `AddCustomer.couponUsedUp` | This customer has already used this order's coupon as often as it allows. Nothing was saved. Pick another customer, or change the coupon first: “Change coupon” on a draft, after “Back to draft” on a reserved order. | ลูกค้ารายนี้ใช้คูปองของออเดอร์นี้ครบจำนวนครั้งที่กำหนดแล้ว ยังไม่มีการบันทึก เลือกลูกค้ารายอื่น หรือเปลี่ยนคูปองก่อน: กด “เปลี่ยนคูปอง” ในฉบับร่าง ส่วนออเดอร์ที่จองแล้วให้กด “กลับเป็นฉบับร่าง” ก่อน |
| `AddCustomer.holdExpired` | The hold ran out, so the customer wasn't added. The order is a draft now: press the button again to add the customer. | การกันรถหมดเวลาแล้ว จึงยังไม่ได้เพิ่มลูกค้า ออเดอร์กลับเป็นฉบับร่างแล้ว กดปุ่มอีกครั้งเพื่อเพิ่มลูกค้า |
| `OrderActions.history.customerAdded` | Customer added | เพิ่มลูกค้าแล้ว |

Help, `docs/help/th/orders/pick-up-a-rental.md`, one sentence: เพิ่มลูกค้าในออเดอร์ด้วย **เพิ่มลูกค้า** ในการ์ดลูกค้า ถ้าออเดอร์ยังไม่มีลูกค้า ปุ่ม **รับรถ** จะเปิด **เพิ่มลูกค้า** ก่อน

## Online booking, parts 1 and 2: damage cover, the time between (25 Dec 2026)

New Thai in `apps/platform/messages/th.json`, drafts for Korn. The two "time free" fields of the booking rules and the two "buffer" fields of a vehicle product are gone; one field takes their place.

| Key | English | Thai |
| --- | --- | --- |
| `Settings.bookingRules.intro` | How far ahead bookings must be made, how short a rental can be, the time between online bookings, and how long a booking is held while someone pays. | ต้องจองล่วงหน้านานแค่ไหน เช่าสั้นที่สุดได้กี่วัน เวลาเว้นระหว่างการจองออนไลน์ และกันรถไว้นานแค่ไหนระหว่างที่ลูกค้าชำระเงิน |
| `Settings.bookingRules.shop.timeBetween` | Time between online bookings (hours) | เวลาเว้นระหว่างการจองออนไลน์ (ชั่วโมง) |
| `Settings.bookingRules.shop.timeBetweenHelp` | A customer can book a vehicle online only this long after its return, and must bring it back this long before its next pickup. 0 is none; up to 168 hours. Your team is not bound by it. A vehicle product can have its own. | ลูกค้าจองรถออนไลน์ได้เมื่อรถคืนมาแล้วครบเวลานี้ และต้องคืนรถก่อนการรับรถครั้งถัดไปอย่างน้อยเท่านี้ 0 คือไม่มี สูงสุด 168 ชั่วโมง ทีมงานไม่ต้องทำตามเวลานี้ รถแต่ละรุ่นตั้งเวลาของตัวเองได้ |
| `Settings.bookingRules.location.noticeHelp` | How long before pickup an online booking must be made: 0 to 720 hours. 0 is none. | ต้องจองออนไลน์ก่อนรับรถนานแค่ไหน 0 ถึง 720 ชั่วโมง 0 คือไม่ต้องแจ้งล่วงหน้า |
| `Settings.bookingRules.filledIn` | Filled in for you. It counts once you press Save. | ใส่ไว้ให้แล้ว จะมีผลเมื่อกดบันทึก |
| `Fleet.model.timeBetween` | Time between online bookings (hours) | เวลาเว้นระหว่างการจองออนไลน์ (ชั่วโมง) |
| `Fleet.model.timeBetweenHelp` | Blank uses the shop's time. 0 is none. Your team is not bound by it. Decimals are fine: 0.5 is half an hour. | เว้นว่างเพื่อใช้เวลาของร้าน 0 คือไม่มี ทีมงานไม่ต้องทำตามเวลานี้ ใส่ทศนิยมได้ เช่น 0.5 คือครึ่งชั่วโมง |
| `FormErrors.bookingRulesNotice` | Enter whole hours from 0 to 720. 0 is no notice. | ใส่จำนวนชั่วโมงเต็ม 0 ถึง 720 โดย 0 คือไม่ต้องแจ้งล่วงหน้า |
| `FormErrors.bookingRulesTimeBetween` | Enter the hours, or 0 for no time between. | ใส่จำนวนชั่วโมง หรือ 0 ถ้าไม่ต้องการเว้นเวลา |
| `NextPickup.line` | Next pickup of this bike: {when}. | รับรถคันนี้ครั้งถัดไป: {when} |
| `OrderPage.onlineHold` | A customer is still making this booking online. Until it is confirmed you can only cancel it. | ลูกค้ากำลังทำการจองนี้ทางออนไลน์ คุณยกเลิกได้อย่างเดียวจนกว่าการจองจะได้รับการยืนยัน |
| `OrderActions.refusal.online_hold` | The customer hasn't finished this online booking yet. Until it is confirmed you can only cancel it. Nothing was changed. | ลูกค้ายังจองออนไลน์รายการนี้ไม่เสร็จ คุณยกเลิกได้อย่างเดียวจนกว่าการจองจะได้รับการยืนยัน ยังไม่มีการเปลี่ยนแปลง |
| `Products.general.damageCover` | This is damage cover | รายการนี้คือความคุ้มครองความเสียหาย |
| `Products.general.damageCoverHelp` | Tick it for cover for damage to the vehicle, so the app can tell it from a delivery or another service. | เลือกหากเป็นความคุ้มครองความเสียหายของรถ เพื่อให้ระบบแยกจากการส่งรถหรือบริการอื่นได้ |
| `Products.history.field.damage_cover` | Damage cover | ความคุ้มครองความเสียหาย |

The weekday and time in `NextPickup.line` come from the browser: "วันอังคาร 09:00".

Help, one line each in `docs/help/th/orders/extend-a-rental.md` and `change-rental-dates.md`: แอปอาจบอกว่า "รับรถคันนี้ครั้งถัดไป: วันอังคาร 09:00" แปลว่ารถคันนี้มีคนรับต่อไม่นานหลังเวลาคืนใหม่ เป็นเพียงข้อมูลให้ทราบ ทำรายการต่อได้

In `docs/help/th/orders/create-an-order.md`: รายการอาจบอกว่า "รับรถคันนี้ครั้งถัดไป: วันอังคาร 09:00" แปลว่ารถคันนี้มีคนรับต่อไม่นานหลังเวลาคืน ทำรายการต่อได้

In `docs/help/th/orders/cancel-a-rental-or-order.md`: การจองที่ลูกค้ากำลังทำในหน้าจองของร้านจะอยู่ในสถานะ **กันไว้ชั่วคราว** จนกว่าจะชำระเงินหรือได้รับการยืนยัน ระหว่างนั้นคุณทำได้เพียง **ยกเลิกออเดอร์** เมื่อยืนยันแล้วจึงแก้ไขได้เหมือนออเดอร์อื่น

## Papers screens (25 Dec 2026)

New Thai in `apps/platform/messages/th.json`, a draft for Korn. The names of the papers are the printed ones (`lib/papers/templates/v1/labels.ts`).

| Key | English | Thai |
| --- | --- | --- |
| `Papers.title` | Papers | เอกสาร |
| `Papers.intro` | Tax invoices, receipts, credit notes and deposit slips of your shop. | ใบกำกับภาษี ใบเสร็จรับเงิน ใบลดหนี้ และใบรับเงินประกันของร้าน |
| `Papers.off` | Papers are not switched on. Payments get no paper number yet. | ยังไม่ได้เปิดใช้เอกสาร การชำระเงินจึงยังไม่มีเลขที่เอกสาร |
| `Papers.offOwner` | The shop's owner switches them on in Settings › Papers. | เจ้าของร้านเปิดใช้ได้ที่ ตั้งค่าร้าน › เอกสาร |
| `Papers.toSettings` | Open Settings › Papers | เปิด ตั้งค่าร้าน › เอกสาร |
| `Papers.kind.TI` | Tax invoice / Receipt | ใบกำกับภาษี/ใบเสร็จรับเงิน |
| `Papers.kind.RC` | Receipt | ใบเสร็จรับเงิน |
| `Papers.kind.CN` | Credit note | ใบลดหนี้ |
| `Papers.kind.RF` | Refund receipt | ใบรับเงินคืน |
| `Papers.kind.DP` | Deposit slip | ใบรับเงินประกันความเสียหาย |
| `Papers.kind.DR` | Deposit return slip | ใบคืนเงินประกันความเสียหาย |
| `Papers.kind.INV` | Invoice | ใบแจ้งหนี้ |
| `Papers.show` | Show | ดู |
| `Papers.print` | Print | พิมพ์ |
| `Papers.showOf` | Show {code} | ดู {code} |
| `Papers.printOf` | Print {code} | พิมพ์ {code} |
| `Papers.newTab` | opens in a new tab | เปิดในแท็บใหม่ |
| `Papers.missing` | Paper missing | ยังไม่มีเอกสาร |
| `Papers.beforeSwitch` | Taken before papers were switched on | รับเงินก่อนเปิดใช้เอกสาร |
| `Papers.unread` | The papers of this order can't be shown right now. The payments shown below are right. | ตอนนี้แสดงเอกสารของออเดอร์นี้ไม่ได้ รายการชำระเงินที่แสดงด้านล่างถูกต้อง |
| `Papers.make.button` | Make paper | ออกเอกสาร |
| `Papers.make.working` | Making… | กำลังออกเอกสาร… |
| `Papers.make.done` | Paper made: {code} | ออกเอกสารแล้ว: {code} |
| `Papers.make.refused.name_unprintable` | The customer's name, address or tax ID has letters that can't be printed. Write it in Thai or English letters, then make the paper again. | ชื่อ ที่อยู่ หรือเลขประจำตัวผู้เสียภาษีของลูกค้ามีตัวอักษรที่พิมพ์ไม่ได้ แก้เป็นตัวอักษรไทยหรืออังกฤษ แล้วออกเอกสารอีกครั้ง |
| `Papers.make.refused.shop_unprintable` | The shop's own details have letters that can't be printed. The owner corrects them in Settings › Papers. | ข้อมูลของร้านมีตัวอักษรที่พิมพ์ไม่ได้ เจ้าของร้านแก้ได้ที่ ตั้งค่าร้าน › เอกสาร |
| `Papers.make.refused.too_long` | A name or a text on this order is too long for a paper. Make it shorter, then try again. | ชื่อหรือข้อความในออเดอร์นี้ยาวเกินไปสำหรับเอกสาร ทำให้สั้นลงแล้วลองอีกครั้ง |
| `Papers.make.refused.invoice_missing` | The paper of the payment that was given back is missing too. Make that one first. | การชำระเงินที่คืนไปก็ยังไม่มีเอกสารเช่นกัน ออกเอกสารนั้นก่อน |
| `Papers.make.refused.try_again` | Someone else was working on this order. No paper was made: try again. | มีคนอื่นกำลังทำออเดอร์นี้อยู่ ยังไม่ได้ออกเอกสาร ลองอีกครั้ง |
| `Papers.make.refused.not_allowed` | Your role can't make papers in this shop, or can't any more. | ตำแหน่งของคุณออกเอกสารในร้านนี้ไม่ได้ หรือไม่ได้แล้ว |
| `Papers.make.refused.not_found` | This payment isn't in this shop. | ไม่พบการชำระเงินนี้ในร้านนี้ |
| `Papers.make.refused.not_missing` | This paper isn't missing any more. Someone may have just made it. | เอกสารนี้ไม่ได้ขาดแล้ว อาจมีคนเพิ่งออกให้ |
| `Papers.make.refused.failed` | The paper could not be made. The payment is safe. Try again; if it fails again, tell Mango Works. | ออกเอกสารไม่ได้ การชำระเงินไม่ได้รับผลกระทบ ลองอีกครั้ง ถ้ายังไม่ได้ แจ้ง Mango Works |
| `Papers.make.refused.no_answer` | No answer came back. The paper may have been made: look here again before you press once more. | ไม่ได้รับคำตอบกลับ เอกสารอาจออกแล้ว ดูที่นี่อีกครั้งก่อนกดซ้ำ |
| `Papers.missingList.title` | {count, plural, one {# paper is missing} other {# papers are missing}} | {count, plural, other {ยังไม่มีเอกสาร # รายการ}} |
| `Papers.missingList.help` | The money is recorded. Only the paper wasn't made. | บันทึกเงินไว้แล้ว มีเพียงเอกสารที่ยังไม่ได้ออก |
| `Papers.list.title` | All papers | เอกสารทั้งหมด |
| `Papers.list.none` | No papers here. | ไม่มีเอกสาร |
| `Papers.list.walkIn` | Walk-in customer | ลูกค้าทั่วไป |
| `Papers.list.order` | Order #{number} | ออเดอร์ #{number} |
| `Papers.list.corrects` | for {code} | ของ {code} |
| `Papers.list.canceled` | Canceled | ยกเลิก |
| `Papers.list.older` | Older papers | เอกสารเก่ากว่า |
| `Papers.list.newest` | Back to the newest | กลับไปที่ล่าสุด |
| `Papers.filter.kind` | Kind | ประเภท |
| `Papers.filter.all` | All kinds | ทุกประเภท |
| `Papers.filter.from` | From | ตั้งแต่ |
| `Papers.filter.to` | To | ถึง |
| `Papers.filter.apply` | Show these | แสดง |
| `Papers.filter.clear` | Clear | ล้าง |
| `Papers.problem.failed` | The papers can't be read right now. Try again in a moment. | ตอนนี้อ่านเอกสารไม่ได้ ลองอีกครั้งในอีกสักครู่ |
| `Papers.problem.not_allowed` | Only owners and managers see this page. | เฉพาะเจ้าของร้านและผู้จัดการเท่านั้นที่ดูหน้านี้ได้ |
| `Papers.problem.not_found` | Only owners and managers see this page. | เฉพาะเจ้าของร้านและผู้จัดการเท่านั้นที่ดูหน้านี้ได้ |
| `Papers.csv.date` | Date | วันที่ |
| `Papers.csv.number` | Paper number | เลขที่เอกสาร |
| `Papers.csv.kind` | Kind | ประเภท |
| `Papers.csv.customer` | Customer | ลูกค้า |
| `Papers.csv.order` | Order number | เลขที่ออเดอร์ |
| `Papers.csv.sales` | Sales | ยอดขาย |
| `Papers.csv.beforeVat` | Before VAT | ก่อน VAT |
| `Papers.csv.vat` | VAT | VAT |
| `Papers.csv.deposits` | Deposits | เงินมัดจำ |
| `Papers.csv.currency` | Currency | สกุลเงิน |
| `Papers.csv.corrects` | Corrects paper | อ้างถึงเอกสาร |
| `Papers.csv.status` | Status | สถานะ |
| `Papers.csv.issued` | Issued | ออกแล้ว |
| `Papers.pdf.notFound` | This paper isn't in your shop, or your role can't open it. | ไม่พบเอกสารนี้ในร้านของคุณ หรือตำแหน่งของคุณเปิดไม่ได้ |
| `Papers.pdf.failed` | This paper can't be shown right now. Try again in a moment. | ตอนนี้แสดงเอกสารนี้ไม่ได้ ลองอีกครั้งในอีกสักครู่ |
| `Papers.pdf.detailsMissing` | Save the shop's legal name and address first, in Settings › Papers. | บันทึกชื่อตามกฎหมายและที่อยู่ของร้านก่อน ที่ ตั้งค่าร้าน › เอกสาร |
| `Settings.nav.papers` | Papers | เอกสาร |
| `Settings.papers.title` | Papers | เอกสาร |
| `Settings.papers.intro` | Your shop's details on tax invoices, receipts and deposit slips. | ข้อมูลของร้านบนใบกำกับภาษี ใบเสร็จรับเงิน และใบรับเงินประกัน |
| `Settings.papers.unread` | The settings can't be read right now. Try again in a moment. | ตอนนี้อ่านการตั้งค่าไม่ได้ ลองอีกครั้งในอีกสักครู่ |
| `Settings.papers.on` | Papers are on since {date}. Every payment gets its paper. | เปิดใช้เอกสารตั้งแต่ {date} ทุกการชำระเงินจะมีเอกสาร |
| `Settings.papers.toList` | See all papers | ดูเอกสารทั้งหมด |
| `Settings.papers.details.title` | The shop on the paper | ข้อมูลร้านบนเอกสาร |
| `Settings.papers.details.intro` | A change counts for new papers. Papers already made stay as they are. | การแก้ไขมีผลกับเอกสารใหม่ เอกสารที่ออกแล้วจะคงเดิม |
| `Settings.papers.details.legalName` | Legal name | ชื่อตามกฎหมาย |
| `Settings.papers.details.legalNameHelp` | As it is registered, with “Co., Ltd.” if it has that. | ตามที่จดทะเบียนไว้ รวม “บริษัท … จำกัด” ถ้ามี |
| `Settings.papers.details.address` | Address | ที่อยู่ |
| `Settings.papers.details.vat` | The shop is registered for VAT | ร้านจดทะเบียนภาษีมูลค่าเพิ่ม (VAT) |
| `Settings.papers.details.vatHelp` | Then payments with VAT get a tax invoice. Without it they get a receipt. | การชำระเงินที่มี VAT จะได้ใบกำกับภาษี ถ้าไม่ได้จดทะเบียนจะได้ใบเสร็จรับเงิน |
| `Settings.papers.details.taxId` | Tax ID | เลขประจำตัวผู้เสียภาษี |
| `Settings.papers.details.branch` | Head office or branch | สำนักงานใหญ่หรือสาขา |
| `Settings.papers.details.branchNone` | Not set | ยังไม่ระบุ |
| `Settings.papers.details.headOffice` | Head office | สำนักงานใหญ่ |
| `Settings.papers.details.branchNumbered` | Branch | สาขา |
| `Settings.papers.details.branchNumber` | Branch number | เลขที่สาขา |
| `Settings.papers.details.branchNumberHelp` | The five digits it is registered with, like 00001. | ตัวเลขห้าหลักตามที่จดทะเบียน เช่น 00001 |
| `Settings.papers.numbers.title` | First numbers | เลขที่เริ่มต้น |
| `Settings.papers.numbers.intro` | Only if you go on from your own paper book. Empty: it starts at 1. | ใช้เมื่อต้องการนับต่อจากเล่มเอกสารเดิมเท่านั้น เว้นว่าง: เริ่มที่ 1 |
| `Settings.papers.numbers.started` | Papers were made already, so this stays. | ออกเอกสารไปแล้ว จึงเปลี่ยนไม่ได้ |
| `Settings.papers.save` | Save details | บันทึกข้อมูล |
| `Settings.papers.switch.title` | Switch papers on | เปิดใช้เอกสาร |
| `Settings.papers.switch.once` | This can't be undone. From then on every payment, refund and deposit gets a paper with its own number, and no number may be left out. | เปิดแล้วปิดไม่ได้ จากนั้นทุกการชำระเงิน การคืนเงิน และเงินมัดจำจะมีเอกสารพร้อมเลขที่ และห้ามข้ามเลขที่ |
| `Settings.papers.switch.first` | Save the legal name and the address first. | บันทึกชื่อตามกฎหมายและที่อยู่ก่อน |
| `Settings.papers.switch.look` | 1. Look at a sample with the details you saved. | 1. ดูตัวอย่างที่ใช้ข้อมูลที่บันทึกไว้ |
| `Settings.papers.switch.sample` | Show the sample | ดูตัวอย่าง |
| `Settings.papers.switch.then` | 2. If everything on it is right, switch papers on. | 2. ถ้าทุกอย่างถูกต้อง ให้เปิดใช้เอกสาร |
| `Settings.papers.switch.button` | Switch papers on | เปิดใช้เอกสาร |
| `Settings.papers.switch.askTitle` | Switch papers on for good? | เปิดใช้เอกสารอย่างถาวรใช่ไหม |
| `Settings.papers.switch.ask` | Is every detail on the sample right? You can't switch papers off again. | ข้อมูลทุกอย่างบนตัวอย่างถูกต้องแล้วใช่ไหม เปิดแล้วจะปิดไม่ได้อีก |
| `Settings.papers.switch.yes` | Yes, switch on | ใช่ เปิดใช้ |
| `Settings.papers.switch.no` | Not now | ยังไม่เปิด |
| `Settings.papers.switch.working` | Switching on… | กำลังเปิดใช้… |
| `Settings.papers.switch.refused.papers_not_open` | Papers can't be switched on yet. Mango Works opens them for your shop first. Your details are saved. | ยังเปิดใช้เอกสารไม่ได้ Mango Works ต้องเปิดให้ร้านของคุณก่อน ข้อมูลของคุณบันทึกไว้แล้ว |
| `Settings.papers.switch.refused.detail_missing` | A detail is missing. A shop registered for VAT also needs the tax ID, and head office or branch. Save it above, then look at the sample again. | ข้อมูลยังไม่ครบ ร้านที่จดทะเบียน VAT ต้องมีเลขประจำตัวผู้เสียภาษี และสำนักงานใหญ่หรือสาขาด้วย บันทึกด้านบน แล้วดูตัวอย่างอีกครั้ง |
| `Settings.papers.switch.refused.tax_profile_unfit` | The shop isn't registered for VAT, but a tax rate above 0% is still in Settings › Pricing and tax. Archive it there, or tick that the shop is registered. | ร้านไม่ได้จดทะเบียน VAT แต่ยังมีอัตราภาษีมากกว่า 0% ที่ ตั้งค่าร้าน › ราคาและภาษี เก็บอัตรานั้นเข้าคลัง หรือเลือกว่าร้านจดทะเบียนแล้ว |
| `Settings.papers.switch.refused.deposit_vat_unsettled` | Your shop charges VAT on deposits when they are taken. Papers for that aren't ready yet. | ร้านของคุณคิด VAT จากเงินมัดจำตอนรับเงิน เอกสารสำหรับกรณีนี้ยังไม่พร้อม |
| `Settings.papers.switch.refused.changed` | The details changed after you opened this page. Look at the sample again first. | ข้อมูลเปลี่ยนไปหลังจากที่คุณเปิดหน้านี้ ดูตัวอย่างอีกครั้งก่อน |
| `Settings.papers.switch.refused.not_allowed` | Only the shop's owner can switch papers on. | เฉพาะเจ้าของร้านเท่านั้นที่เปิดใช้เอกสารได้ |
| `Settings.papers.switch.refused.try_again` | Someone else was saving these settings. Nothing was switched on: try again. | มีคนอื่นกำลังบันทึกการตั้งค่านี้อยู่ ยังไม่ได้เปิดใช้ ลองอีกครั้ง |
| `Settings.papers.switch.refused.failed` | Papers were not switched on. Try again in a moment. | ยังไม่ได้เปิดใช้เอกสาร ลองอีกครั้งในอีกสักครู่ |
| `Settings.papers.switch.refused.no_answer` | No answer came back. Papers may be on: reload this page and look. | ไม่ได้รับคำตอบกลับ เอกสารอาจเปิดใช้แล้ว โหลดหน้านี้ใหม่เพื่อดู |
| `Settings.papers.errors.ownerOnly` | Only the shop's owner can change this. | เฉพาะเจ้าของร้านเท่านั้นที่แก้ไขได้ |
| `Settings.papers.errors.saveFailed` | This could not be saved. Try again. | บันทึกไม่ได้ ลองอีกครั้ง |
| `Settings.papers.errors.tryAgain` | Someone else was saving these settings. Try again. | มีคนอื่นกำลังบันทึกการตั้งค่านี้อยู่ ลองอีกครั้ง |
| `Settings.papers.errors.tooLong` | This is too long. | ข้อความนี้ยาวเกินไป |
| `Settings.papers.errors.unprintable` | This has letters that can't be printed. Use Thai or English letters. | มีตัวอักษรที่พิมพ์ไม่ได้ ใช้ตัวอักษรไทยหรืออังกฤษ |
| `Settings.papers.errors.branch` | Type the five digits, like 00001. | ใส่ตัวเลขห้าหลัก เช่น 00001 |
| `Settings.papers.errors.firstNumber` | Type a whole number from 1 to 999999999. | ใส่จำนวนเต็มตั้งแต่ 1 ถึง 999999999 |
| `Settings.papers.errors.started` | Papers of this kind were made already, so the first number stays. | ออกเอกสารประเภทนี้ไปแล้ว จึงเปลี่ยนเลขที่เริ่มต้นไม่ได้ |
| `Settings.papers.errors.needed` | A paper needs this. It can't be empty while papers are on. | เอกสารต้องมีข้อมูลนี้ เว้นว่างไม่ได้เมื่อเปิดใช้เอกสารแล้ว |
| `Settings.papers.errors.taxProfile` | A tax rate above 0% is still in Settings › Pricing and tax. Archive it there first. | ยังมีอัตราภาษีมากกว่า 0% ที่ ตั้งค่าร้าน › ราคาและภาษี เก็บอัตรานั้นเข้าคลังก่อน |
| `Settings.papers.errors.depositVat` | Your shop charges VAT on deposits when they are taken. Papers for that aren't ready yet. | ร้านของคุณคิด VAT จากเงินมัดจำตอนรับเงิน เอกสารสำหรับกรณีนี้ยังไม่พร้อม |
| `Customers.delete.papers.missing` | {count, plural, one {# tax paper is still missing. Make it first.} other {# tax papers are still missing. Make them first.}} | {count, plural, other {ยังไม่มีเอกสารภาษี # รายการ ออกเอกสารก่อน}} |
| `Customers.delete.papers.unread` | Whether a tax paper is still missing can't be read right now. Look at Papers first. | ตอนนี้ตรวจไม่ได้ว่ายังขาดเอกสารภาษีหรือไม่ ดูที่หน้าเอกสารก่อน |
| `Customers.delete.papers.open` | Open Papers | เปิดหน้าเอกสาร |
| `Customers.delete.papers.stay` | Tax papers already issued keep the name, address and tax ID, because the law asks for it. | เอกสารภาษีที่ออกแล้วยังมีชื่อ ที่อยู่ และเลขประจำตัวผู้เสียภาษี เพราะกฎหมายกำหนดไว้ |

New help articles in Thai (`docs/help/th/`, drafts for Korn): `orders/papers.md`, `orders/see-all-papers.md`, `shop-settings/papers.md`; new rows in `team/what-each-role-can-do.md`; two sentences in `customers/delete-a-customer.md`.

### Papers screens, after the review (25 Dec 2026)

`Papers.unread` above has new words. New:

| Key | English | Thai |
| --- | --- | --- |
| `Papers.lookList.title` | {count, plural, one {Look at # refund} other {Look at # refunds}} | {count, plural, other {ตรวจดูการคืนเงิน # รายการ}} |
| `Papers.lookList.help` | The VAT on the paper follows the invoice, not what was given back, so someone should check that it is right. | VAT บนเอกสารเป็นไปตามใบกำกับภาษีเดิม ไม่ใช่ตามรายการที่คืนเงิน จึงควรมีคนตรวจดูว่าถูกต้อง |
| `Papers.pdf.taxIdMissing` | Save the tax ID first. | บันทึกเลขประจำตัวผู้เสียภาษีก่อน |
| `Papers.pdf.changed` | The shop's details changed. Reload the settings page and open the sample again. | ข้อมูลของร้านเปลี่ยนไปแล้ว โหลดหน้าตั้งค่าใหม่แล้วเปิดตัวอย่างอีกครั้ง |
| `Settings.papers.errors.changed` | Someone changed this. Reload the page. | มีคนแก้ไขข้อมูลนี้แล้ว โหลดหน้านี้ใหม่ |
| `Settings.papers.switch.firstTaxId` | Save the tax ID first. | บันทึกเลขประจำตัวผู้เสียภาษีก่อน |
| `Settings.papers.switch.drawing` | Making the sample… | กำลังสร้างตัวอย่าง… |
| `Settings.papers.switch.notDrawn` | The sample could not be made, so papers can't be switched on yet. Try again in a moment. | สร้างตัวอย่างไม่ได้ จึงยังเปิดใช้เอกสารไม่ได้ ลองอีกครั้งในอีกสักครู่ |

New sentences in the help articles (`docs/help/th/`): `orders/papers.md` ("ดู" always says สำเนา), `orders/see-all-papers.md` (refunds to look at, a kept deposit, what has no paper), `shop-settings/papers.md` (the sample first, two refusals).

### Paper to, and Make the paper again (prepared, opens with papers part 1.3)

| Key | English | Thai |
| --- | --- | --- |
| `Papers.to.title` | Paper to | ออกเอกสารในนาม |
| `Papers.to.intro` | Who the papers of order #{number} are made out to. | เอกสารของออเดอร์ #{number} ออกในนามใคร |
| `Papers.to.back` | Order #{number} | ออเดอร์ #{number} |
| `Papers.to.notThere` | This isn't open yet. It comes with the next system update. | ยังไม่เปิดใช้งาน จะมาพร้อมการอัปเดตระบบครั้งถัดไป |
| `Papers.to.failed` | This can't be read right now. Try again in a moment. | ตอนนี้อ่านข้อมูลไม่ได้ ลองอีกครั้งในอีกสักครู่ |
| `Papers.to.next` | The next paper is made out to: | เอกสารใบต่อไปออกในนาม: |
| `Papers.to.walkIn` | Walk-in customer | ลูกค้าทั่วไป |
| `Papers.to.form.title` | Name and tax details | ชื่อและข้อมูลภาษี |
| `Papers.to.form.intro` | Only for a customer who wants a company's name or a tax ID on the paper. | ใช้เมื่อลูกค้าต้องการชื่อบริษัทหรือเลขประจำตัวผู้เสียภาษีบนเอกสารเท่านั้น |
| `Papers.to.form.name` | Name | ชื่อ |
| `Papers.to.form.nameHelp` | In Thai or English letters. | ใช้ตัวอักษรไทยหรืออังกฤษ |
| `Papers.to.form.address` | Address | ที่อยู่ |
| `Papers.to.form.taxId` | Tax ID | เลขประจำตัวผู้เสียภาษี |
| `Papers.to.form.taxIdHelp` | A foreign number with its country first, like US 12-3456789. | เลขของต่างประเทศให้ใส่ประเทศนำหน้า เช่น US 12-3456789 |
| `Papers.to.form.withholds` | This customer withholds tax | ลูกค้ารายนี้หักภาษี ณ ที่จ่าย |
| `Papers.to.form.withholdsHelp` | Then this order gets no papers. It can only be set before the first paper. | ออเดอร์นี้จะไม่มีเอกสาร ตั้งได้ก่อนออกเอกสารใบแรกเท่านั้น |
| `Papers.to.form.save` | Save | บันทึก |
| `Papers.to.errors.notAllowed` | This order isn't in your shop, or your role can't change this. | ไม่พบออเดอร์นี้ในร้านของคุณ หรือตำแหน่งของคุณแก้ไขไม่ได้ |
| `Papers.to.errors.customerChanged` | The order has another customer now. Nothing was saved: reload this page. | ออเดอร์นี้เปลี่ยนลูกค้าแล้ว ยังไม่ได้บันทึก โหลดหน้านี้ใหม่ |
| `Papers.to.errors.customerDeleted` | This customer was deleted, so no new details can be saved. | ลูกค้ารายนี้ถูกลบแล้ว จึงบันทึกข้อมูลใหม่ไม่ได้ |
| `Papers.to.errors.unprintable` | This has letters that can't be printed. Use Thai or English letters. | มีตัวอักษรที่พิมพ์ไม่ได้ ใช้ตัวอักษรไทยหรืออังกฤษ |
| `Papers.to.errors.nameMissing` | An address, tax ID or branch needs a name too. | ถ้าใส่ที่อยู่ เลขประจำตัวผู้เสียภาษี หรือสาขา ต้องใส่ชื่อด้วย |
| `Papers.to.errors.taxId` | This doesn't look like a tax ID. A Thai one has 13 digits. | รูปแบบเลขประจำตัวผู้เสียภาษีไม่ถูกต้อง เลขของไทยมี 13 หลัก |
| `Papers.to.errors.branch` | Type the five digits, like 00001. | ใส่ตัวเลขห้าหลัก เช่น 00001 |
| `Papers.to.errors.hasPapers` | This order has a paper already, so this can't be set any more. | ออเดอร์นี้มีเอกสารแล้ว จึงตั้งค่านี้ไม่ได้อีก |
| `Papers.to.errors.moneyTaken` | Money was taken already, so this can't be taken away any more. | รับเงินไปแล้ว จึงยกเลิกค่านี้ไม่ได้อีก |
| `Papers.to.errors.tooLong` | This is too long. | ข้อความนี้ยาวเกินไป |
| `Papers.to.errors.tryAgain` | Someone else was working on this order. Nothing was saved: try again. | มีคนอื่นกำลังทำออเดอร์นี้อยู่ ยังไม่ได้บันทึก ลองอีกครั้ง |
| `Papers.to.errors.notThere` | This isn't open yet. Nothing was saved. | ยังไม่เปิดใช้งาน ยังไม่ได้บันทึก |
| `Papers.to.errors.failed` | This could not be saved. Try again. | บันทึกไม่ได้ ลองอีกครั้ง |
| `Papers.to.errors.noAnswer` | No answer came back. It may have been saved: reload this page and look. | ไม่ได้รับคำตอบกลับ อาจบันทึกแล้ว โหลดหน้านี้ใหม่เพื่อดู |
| `Papers.again.title` | Papers already made | เอกสารที่ออกแล้ว |
| `Papers.again.help` | They don't change by themselves. A paper made again gets the next number, and the old one is canceled. | เอกสารเหล่านี้ไม่เปลี่ยนตาม เอกสารที่ออกใหม่จะได้เลขที่ถัดไป และใบเดิมจะถูกยกเลิก |
| `Papers.again.button` | Make the paper again | ออกเอกสารใหม่แทนใบเดิม |
| `Papers.again.askTitle` | Make {code} again? | ออกเอกสารใหม่แทน {code} ใช่ไหม |
| `Papers.again.ask` | The new paper will be made out to: | เอกสารใหม่จะออกในนาม: |
| `Papers.again.amounts` | Its date and amounts stay the same. {code} keeps its number and is canceled. | วันที่และยอดเงินคงเดิม {code} ยังมีเลขที่เดิมแต่ถูกยกเลิก |
| `Papers.again.reason` | Why (only for your shop, never on the paper) | สาเหตุ (ดูได้เฉพาะในร้าน ไม่พิมพ์บนเอกสาร) |
| `Papers.again.yes` | Yes, make it again | ใช่ ออกใหม่ |
| `Papers.again.no` | Not now | ยังไม่ออก |
| `Papers.again.working` | Making… | กำลังออกเอกสาร… |
| `Papers.again.done` | Made: {code}, in place of {replaces} | ออกแล้ว: {code} แทน {replaces} |
| `Papers.again.original` | Print the original again | พิมพ์ต้นฉบับอีกครั้ง |
| `Papers.again.refused.not_allowed` | Only owners and managers can make a paper again. | เฉพาะเจ้าของร้านและผู้จัดการเท่านั้นที่ออกเอกสารใหม่ได้ |
| `Papers.again.refused.not_found` | This paper isn't in this shop. | ไม่พบเอกสารนี้ในร้านนี้ |
| `Papers.again.refused.replaced` | Someone made it again already: the new one is {code}. | มีคนออกใหม่ให้แล้ว ใบใหม่คือ {code} |
| `Papers.again.refused.canceled` | This paper is canceled. | เอกสารนี้ถูกยกเลิกแล้ว |
| `Papers.again.refused.follows_paper` | Make {code} again instead. This paper follows it. | ให้ออก {code} ใหม่แทน เอกสารนี้จะเปลี่ยนตาม |
| `Papers.again.refused.wrong_kind` | This kind of paper is never made again. | เอกสารประเภทนี้ออกใหม่ไม่ได้ |
| `Papers.again.refused.month_over` | The month of this paper is over. Ask your accountant. | พ้นเดือนของเอกสารนี้แล้ว โปรดถามนักบัญชี |
| `Papers.again.refused.customer_anonymised` | The customer was deleted, so the paper stays as it is. | ลูกค้าถูกลบแล้ว เอกสารจึงคงเดิม |
| `Papers.again.refused.buyer_missing` | There is no name to make it out to. Save one above first. | ยังไม่มีชื่อที่จะออกเอกสารให้ บันทึกชื่อด้านบนก่อน |
| `Papers.again.refused.buyer_changed` | The details changed in the meantime. Nothing was made: look at them again. | ข้อมูลเปลี่ยนไปในระหว่างนั้น ยังไม่ได้ออกเอกสาร ตรวจดูอีกครั้ง |
| `Papers.again.refused.same_buyer` | It is made out to exactly this already. | เอกสารนี้ออกในนามนี้อยู่แล้ว |
| `Papers.again.refused.unprintable` | The name has letters that can't be printed. Save it in Thai or English letters above. | ชื่อมีตัวอักษรที่พิมพ์ไม่ได้ บันทึกเป็นตัวอักษรไทยหรืออังกฤษด้านบน |
| `Papers.again.refused.try_again` | Someone else was working on this order. No paper was made: try again. | มีคนอื่นกำลังทำออเดอร์นี้อยู่ ยังไม่ได้ออกเอกสาร ลองอีกครั้ง |
| `Papers.again.refused.not_there` | This isn't open yet. No paper was made. | ยังไม่เปิดใช้งาน ยังไม่ได้ออกเอกสาร |
| `Papers.again.refused.failed` | The paper could not be made again. The old one still counts. Try again. | ออกเอกสารใหม่ไม่ได้ ใบเดิมยังใช้ได้ ลองอีกครั้ง |
| `Papers.again.refused.no_answer` | No answer came back. The paper may have been made: reload this page and look. | ไม่ได้รับคำตอบกลับ เอกสารอาจออกแล้ว โหลดหน้านี้ใหม่เพื่อดู |

## Settings › File storage: the box to tick at Google (25 Dec 2026)

Branch `platform/file-storage`. One line under the Connect button. Google's own page shows the Google Drive box not ticked.

| Key | English | Thai |
| --- | --- | --- |
| `Files.drive.tickBox` | On Google's page, tick the box for Google Drive. | ในหน้าของ Google ให้ติ๊กช่อง Google Drive |

## Credit card at the counter, and Select dates (25 Dec 2026)

New or changed Thai, a draft for Korn.

| Where | English | Thai |
| --- | --- | --- |
| The way of paying: `OrderPage.payments.method.terminal`, `Cash.method.terminal`, `Reports.method.terminal`, and on papers | Credit card | บัตรเครดิต |
| A payment made online (was Card, บัตร): `….method.card` in the same three; papers keep บัตร / Card | Card (online) | บัตร (ออนไลน์) |
| `OrderActions.money.terminalFirst` | First on the terminal. This only notes it. | คืนเงินที่เครื่องรูดบัตรก่อน ตรงนี้เป็นเพียงการบันทึก |
| `OrderActions.money.refundChooseCard` | Choose the card payment | เลือกการชำระด้วยบัตรเครดิต |
| `OrderActions.money.refundLeft` | {left} left of {amount} | เหลือ {left} จาก {amount} |
| `OrderActions.money.cardNotForCredit` | What was paid too much belongs to a payment {paid}. Credit card can't be noted for it: give it back in cash or by transfer. | เงินที่ชำระเกินเป็นของการชำระ{paid} จึงบันทึกเป็นบัตรเครดิตไม่ได้ ให้คืนเป็นเงินสดหรือโอนเงิน |
| `OrderActions.money.cardNotForPayment` | This payment was {paid}. Credit card can't be noted for it: give it back in cash or by transfer. | รายการนี้ชำระ{paid} จึงบันทึกเป็นบัตรเครดิตไม่ได้ ให้คืนเป็นเงินสดหรือโอนเงิน |
| `OrderActions.paidBy` (what {paid} becomes) | made in cash / by transfer / by card online / by PromptPay / by credit card / from the deposit / another way | ด้วยเงินสด / ด้วยการโอนเงิน / ด้วยบัตรออนไลน์ / ด้วยพร้อมเพย์ / ด้วยบัตรเครดิต / จากเงินมัดจำ / ด้วยวิธีอื่น |
| `Reports.period.own` (was Own dates, กำหนดเอง) | Select dates | เลือกวันที่ |

Help, changed sentences in `docs/help/th`: `orders/take-a-payment.md` (summary, the second paragraph, step 4), `orders/refund-or-write-off-credit.md` (steps 4 and 5), `orders/security-deposit.md` (what staff take a deposit as), `cash/what-the-drawer-figure-means.md` (what is not in the drawer), `reports/read-the-sales-page.md` (steps 2 and 4, the comparisons), `reports/compare-with-the-cash-close.md` (step 1).

## New order: the free count and the pencil (25 Dec 2026)

New or changed Thai in `apps/platform/messages/th.json`, a draft for Korn. Numbers stand without a counting word ("ว่าง 2", "ขาด 1") because the same line counts motorbikes and helmets.

| Key | English | Thai |
| --- | --- | --- |
| `OrderActions.refusal.price_unit_changed` | This price no longer fits: the rental is priced another way now. Type it again, or undo the change. | ราคานี้ใช้ไม่ได้แล้ว เพราะการเช่าคิดราคาเป็นแบบอื่น พิมพ์ราคาใหม่อีกครั้ง หรือยกเลิกการเปลี่ยนราคา |
| `NewOrderForm.reserveShort` | Reserve, {count} short | จอง (ขาด {count}) |
| `NewOrderForm.hold` | Hold until {time} | กันรถไว้ถึง {time} |
| `NewOrderForm.draftPlate` | A draft holds no vehicle, so the vehicle you chose isn't kept. | แบบร่างไม่กันรถไว้ รถคันที่เลือกจึงไม่ถูกเก็บไว้ |
| `NewOrderForm.price.label.hour` | Price an hour | ราคาต่อชั่วโมง |
| `NewOrderForm.price.label.day` | Price a day | ราคาต่อวัน |
| `NewOrderForm.price.label.week` | Price a week | ราคาต่อสัปดาห์ |
| `NewOrderForm.price.label.month` | Price a month | ราคาต่อเดือน |
| `NewOrderForm.price.label.rental` | Price | ราคา |
| `NewOrderForm.price.each.hour` | {price} an hour | {price} ต่อชั่วโมง |
| `NewOrderForm.price.each.day` | {price} a day | {price} ต่อวัน |
| `NewOrderForm.price.each.week` | {price} a week | {price} ต่อสัปดาห์ |
| `NewOrderForm.price.each.month` | {price} a month | {price} ต่อเดือน |
| `NewOrderForm.price.each.rental` | {price} | {price} |
| `NewOrderForm.price.count.hour` | {count, plural, one {# hour} other {# hours}} | {count, plural, other {# ชั่วโมง}} |
| `NewOrderForm.price.count.day` | {count, plural, one {# day} other {# days}} | {count, plural, other {# วัน}} |
| `NewOrderForm.price.count.week` | {count, plural, one {# week} other {# weeks}} | {count, plural, other {# สัปดาห์}} |
| `NewOrderForm.price.count.month` | {count, plural, one {# month} other {# months}} | {count, plural, other {# เดือน}} |
| `NewOrderForm.price.monthsAndDays` | {months}, {days}: {price} | {months} {days}: {price} |
| `NewOrderForm.price.list` | List price {price} | ราคาปกติ {price} |
| `NewOrderForm.price.undo` | Undo the change | ยกเลิกการเปลี่ยนราคา |
| `NewOrderForm.price.refusedLine` | Line {n}, {name}: {why} | รายการที่ {n} {name}: {why} |
| `NewOrderForm.price.unitChanged` | This price was {was}; the rental is now {now}. | ราคานี้เป็นราคา{was} แต่ตอนนี้การเช่าคิด{now} |
| `NewOrderForm.price.per.hour` | per hour | ต่อชั่วโมง |
| `NewOrderForm.price.per.day` | per day | ต่อวัน |
| `NewOrderForm.price.per.week` | per week | ต่อสัปดาห์ |
| `NewOrderForm.price.per.month` | per month | ต่อเดือน |
| `NewOrderForm.price.per.rental` | one price for the whole rental | ราคาเดียวตลอดการเช่า |
| `FreeCount.free` | {count} free | ว่าง {count} |
| `FreeCount.none` | None free for these dates. | ไม่มีว่างในช่วงวันนี้ |
| `FreeCount.only` | Only {count} free for these dates. | ว่างเพียง {count} ในช่วงวันนี้ |
| `FreeCount.taken` | This vehicle isn't free for these dates. | รถคันนี้ไม่ว่างในช่วงวันนี้ |
| `FreeCount.twice` | This vehicle is already on this order for these dates. | รถคันนี้อยู่ในคำสั่งซื้อนี้แล้วในช่วงวันเดียวกัน |
| `FreeCount.ownLast` | The last one is on another line of this order. | ชิ้นสุดท้ายอยู่ในรายการอื่นของคำสั่งซื้อนี้ |
| `FreeCount.ownRest` | The rest is on other lines of this order. | ที่เหลืออยู่ในรายการอื่นของคำสั่งซื้อนี้ |
| `FreeCount.another` | Another order | คำสั่งซื้ออื่น |
| `FreeCount.has` | {who} has it until {time}. | {who} ใช้อยู่ถึง {time} |
| `FreeCount.first` | The first one is with {who} until {time}. | คันแรกที่จะว่างอยู่กับ {who} ถึง {time} |
| `FreeCount.holds` | {who} holds it until {time}. | {who} กันรถไว้ถึง {time} |
| `FreeCount.holdsFirst` | {who} holds the first one until {time}. | {who} กันคันแรกไว้ถึง {time} |
| `FreeCount.keptAfter` | With the time between rentals, {who} keeps it until {time}. | รวมเวลาเว้นระหว่างการเช่า {who} ใช้รถคันนี้ถึง {time} |
| `FreeCount.neededBefore` | With the time between rentals, {who} needs it back by {time}. | รวมเวลาเว้นระหว่างการเช่า {who} ต้องใช้รถคันนี้ ต้องคืนภายใน {time} |
| `FreeCount.late` | {who} has it and is late: it was due back {time}. | {who} ยังไม่คืน เลยกำหนดคืน {time} |
| `FreeCount.waiting` | {who} is still waiting for one. | {who} ยังรอรถอยู่ |
| `FreeCount.one` | One | หนึ่งคัน |
| `FreeCount.repair` | {who} is in repair. | {who} กำลังซ่อม |
| `FreeCount.repairUntil` | {who} is in repair until {time}. | {who} กำลังซ่อมถึง {time} |
| `FreeCount.repairMany` | {count} are in repair. | กำลังซ่อม {count} คัน |
| `FreeCount.draft` | This draft holds no vehicle: others can still book it. Each line says how many are free now. | แบบร่างนี้ยังไม่กันรถไว้ คนอื่นยังจองได้ แต่ละรายการบอกจำนวนที่ว่างตอนนี้ |
| `FreeCount.still` | Still {count} short. | ยังขาดอยู่ {count} |
| `FreeCount.freeNow` | {count} free now. | ตอนนี้ว่าง {count} |

Help, `docs/help/th/orders/create-an-order.md`: steps 3 and 6, the paragraph on changing a price, the section "เมื่อมีว่างไม่พอ", and the sentence on a draft.

## The order page's words (25 Dec 2026)

New or changed Thai in `apps/platform/messages/th.json`, a draft for Korn.

| Key | English | Thai |
| --- | --- | --- |
| `OrderPage.more.refund`, `OrderActions.money.refundTitle` | Refund | คืนเงิน |
| `OrderPage.header.heldDraft` | Held until {time}. Then the bikes are free again and this becomes a draft. | กันไว้ถึง {time} หลังจากนั้นรถจะว่างอีกครั้ง และออเดอร์นี้จะกลับเป็นฉบับร่าง |
| `OrderPage.header.heldCanceled` | Held until {time}. Then the bikes are free again and this order is canceled. | กันไว้ถึง {time} หลังจากนั้นรถจะว่างอีกครั้ง และออเดอร์นี้จะถูกยกเลิก |
| `OrderPage.totals.deposit` | Security deposit | เงินมัดจำ |
| `OrderActions.money.dueNow` | Due now {now} · due later {later}. | ต้องชำระตอนนี้ {now} · ชำระภายหลัง {later} |
| `OrderChanges.reserve.priceNow` | The price is now {now} (was {was}) | ราคาตอนนี้คือ {now} (เดิม {was}) |
| `OrderChanges.reserve.lineNow` | {name}: now {now} (was {was}) | {name}: ตอนนี้ {now} (เดิม {was}) |
| `OrderChanges.reserve.periodNow` | {name} from {date}: now {now} (was {was}) | {name} ตั้งแต่ {date}: ตอนนี้ {now} (เดิม {was}) |
| `OrderChanges.reserve.depositNow` | The deposit is now {now} (was {was}) | เงินมัดจำตอนนี้ {now} (เดิม {was}) |
| `OrderChanges.reserve.vatChanged` | The VAT rate has changed. | อัตรา VAT เปลี่ยนไปแล้ว |
| `OrderChanges.reserve.confirm` | Reserve for {amount} | จองในราคา {amount} |
| `OrderChanges.reserve.holdConfirm` | Hold for {amount} | กันรถในราคา {amount} |

Help, one or two sentences each in `docs/help/th/orders/`: `security-deposit.md`, `take-a-payment.md`, `create-an-order.md`, `find-an-order.md`, `undo-archive-and-restore.md`, `refund-or-write-off-credit.md`.

## Cancel order and "Paid too much" (25 Dec 2026)

New or changed Thai in `apps/platform/messages/th.json`, a draft for Korn.

| Key | English | Thai |
| --- | --- | --- |
| `Settings.orders.permissions.staff_can_write_off_credit` | Keep the money | เก็บเงินไว้ |
| `Settings.orders.permissions.staff_can_write_off_credit_help` | Keep what a customer paid too much, without paying it back. | เก็บเงินที่ลูกค้าชำระเกินไว้โดยไม่คืนเงิน |
| `OrderPage.payments.kind.credit_write_off` | Money kept | ร้านเก็บเงินไว้ |
| `OrderPage.cancel.titleOrder` | Cancel order #{number}? | ยกเลิกออเดอร์ #{number} หรือไม่ |
| `OrderPage.cancel.titleDraft` | Cancel this order? | ยกเลิกออเดอร์นี้หรือไม่ |
| `OrderPage.cancel.bikesFree` | The bikes will be free again. | รถจะว่างอีกครั้ง |
| `OrderActions.refusal.refund_other_payment` | What was paid too much belongs to another payment. Nothing was refunded: open Refund again and choose that payment, or "Any payment with money paid too much". | เงินที่ชำระเกินเป็นของการชำระเงินรายการอื่น ยังไม่มีการคืนเงิน โปรดเปิดการคืนเงินอีกครั้ง แล้วเลือกการชำระรายการนั้น หรือ "การชำระใดก็ได้ที่มีเงินชำระเกิน" |
| `OrderActions.money.refundOtherPayment` | What was paid too much belongs to the payment of {payment}. Refund that one? | เงินที่ชำระเกินเป็นของการชำระเงิน {payment} คืนเงินจากรายการนั้นหรือไม่ |
| `OrderPage.cancel.paid` | {amount} is paid on this order: | ออเดอร์นี้ชำระแล้ว {amount}: |
| `OrderPage.cancel.paidOnly` | {amount} is paid on this order. | ออเดอร์นี้ชำระแล้ว {amount} |
| `OrderPage.cancel.refund` | Refund {amount} | คืนเงิน {amount} |
| `OrderPage.cancel.refundHelp` | Next you say how it goes back: cash, transfer. | ขั้นต่อไปเลือกว่าคืนอย่างไร: เงินสด หรือโอนเงิน |
| `OrderPage.cancel.keep` | Keep the money | เก็บเงินไว้ |
| `OrderPage.cancel.keepHelp` | The shop keeps {amount} and owes the customer nothing. Sales don't change. | ร้านเก็บ {amount} ไว้และไม่ค้างลูกค้า ยอดขายไม่เปลี่ยน |
| `OrderPage.cancel.later` | Decide later | ตัดสินใจภายหลัง |
| `OrderPage.cancel.laterHelp` | It stays on the order as “Paid too much”. | จะแสดงในออเดอร์ว่า “ชำระเกิน” |
| `OrderPage.cancel.deposit` | The deposit of {amount} is still with the shop. | เงินมัดจำ {amount} ยังอยู่ที่ร้าน |
| `OrderPage.cancel.depositApart` | It is not part of the {paid}. | ไม่รวมอยู่ใน {paid} |
| `OrderPage.cancel.giveBack` | Give the deposit back next | คืนเงินมัดจำเป็นขั้นต่อไป |
| `OrderPage.canceled.plain` | Canceled {time}. | ยกเลิกเมื่อ {time} |
| `OrderPage.canceled.deposit` | The deposit of {amount} is still with the shop. | เงินมัดจำ {amount} ยังอยู่ที่ร้าน |
| `OrderPage.canceled.giveBack` | Give the deposit back | คืนเงินมัดจำ |
| `OrderPage.paidTooMuch.label` | Paid too much | ชำระเกิน |
| `OrderPage.paidTooMuch.refund` | Refund | คืนเงิน |
| `OrderPage.paidTooMuch.keep` | Keep the money | เก็บเงินไว้ |
| `OrderPage.paidTooMuch.askManager` | Ask a manager to refund it. | ขอให้ผู้จัดการคืนเงิน |
| `OrderActions.refusal.credit` | Money was paid too much on this order: refund it or keep the money first. | ออเดอร์นี้มีเงินที่ชำระเกิน โปรดคืนเงินหรือเก็บเงินไว้ก่อน |
| `OrderActions.refusal.no_credit` | Nothing is paid too much on this order. | ออเดอร์นี้ไม่มีเงินที่ชำระเกิน |
| `OrderActions.refusal.write_off_not_kept` | That money can't be kept now. | ตอนนี้เก็บเงินนั้นไว้ไม่ได้ |
| `OrderActions.refusal.keep_changed` | {amount} is paid too much now, not what the screen said. Nothing was kept: look at the order, then choose again. | ตอนนี้ชำระเกิน {amount} ซึ่งไม่ตรงกับที่หน้าจอแสดง ยังไม่ได้เก็บเงินไว้ โปรดดูออเดอร์แล้วเลือกอีกครั้ง |
| `OrderActions.money.creditNow` | Paid too much: {amount}. | ชำระเกิน: {amount} |
| `OrderActions.step.write_off.title` | Keep the money | เก็บเงินไว้ |
| `OrderActions.step.write_off.intro` | The shop keeps {amount} and owes the customer nothing. Sales don't change. | ร้านเก็บ {amount} ไว้และไม่ค้างลูกค้า ยอดขายไม่เปลี่ยน |
| `OrderActions.step.write_off.confirm` | Keep {amount} | เก็บ {amount} ไว้ |
| `OrderActions.history.event.credit_write_off` | Money kept | ร้านเก็บเงินไว้ |
| `OrderPage.cancel.reason` | Reason, if you want to give one | เหตุผล หากต้องการระบุ |
| `OrderPage.cancel.reasonExample` | For example: flight moved, no-show | เช่น เที่ยวบินเลื่อน ลูกค้าไม่มา |
| `OrderPage.canceled.note` | Reason: {note} | เหตุผล: {note} |

Help, rewritten: `docs/help/th/orders/cancel-a-rental-or-order.md` and `docs/help/th/orders/refund-or-write-off-credit.md` (its title is now "คืนเงินที่ชำระเกิน หรือเก็บเงินไว้"). One line each: `take-a-payment.md`, `undo-archive-and-restore.md`, `shop-settings/order-settings.md`.

## Money saved already with another amount (25 Dec 2026)

New Thai in `apps/platform/messages/th.json`, a draft for Korn. For a payment, a refund and a deposit.

| Where | English | ไทย |
| --- | --- | --- |
| `OrderActions.refusal.key_reused_money` | This was saved already with another amount. Look at the list below. | รายการนี้บันทึกไปแล้วด้วยจำนวนเงินอื่น โปรดดูรายการด้านล่าง |

## Money rules, sign-in, and the customer's documents: lines that had no place here yet (25 Dec 2026)

New or changed Thai in `apps/platform/messages/th.json`, a draft for Korn, found missing from this list when the parts were put together.

| Where | English | ไทย |
| --- | --- | --- |
| `Login.tooManyTries` | Too many tries. Wait 15 minutes, or sign in another way. | ลองหลายครั้งเกินไป โปรดรอ 15 นาที หรือเข้าสู่ระบบด้วยวิธีอื่น |
| `Login.confirmTitle` | Sign in to Mango Works | เข้าสู่ระบบ Mango Works |
| `Login.confirmIntro` | Press the button to finish signing in. | กดปุ่มเพื่อเข้าสู่ระบบให้เสร็จ |
| `Team.errorRecentSignIn` | To change a role, sign in again first (your sign-in is older than 10 minutes). | หากต้องการเปลี่ยนบทบาท โปรดเข้าสู่ระบบอีกครั้งก่อน (คุณเข้าสู่ระบบมานานกว่า 10 นาทีแล้ว) |
| `FormErrors.invalid_renewal` | This record couldn’t be saved. Check its type and its dates. | บันทึกรายการนี้ไม่ได้ กรุณาตรวจประเภทและวันที่ |
| `FleetCare.refusal.invalid_renewal` | This record can't be saved like this. Check its kind and dates. | บันทึกแบบนี้ไม่ได้ ตรวจสอบประเภทและวันที่ |
| `OrderActions.refusal.hold_expired_money` | The hold ran out, so this money was not recorded. Hold or reserve the order again, then record it. | การกันรถหมดเวลาแล้ว จึงยังไม่ได้บันทึกเงินนี้ โปรดกันรถหรือจองอีกครั้งก่อน แล้วค่อยบันทึกเงิน |
| `OrderActions.refusal.hold_expired_money_online` | The hold ran out, so this money was not recorded. This online order can't be held again: make a new order, then record the money there. | การกันรถหมดเวลาแล้ว จึงยังไม่ได้บันทึกเงินนี้ คำสั่งซื้อออนไลน์นี้กันรถอีกครั้งไม่ได้ โปรดสร้างคำสั่งซื้อใหม่ แล้วบันทึกเงินที่นั่น |
| `OrderActions.hold.moneyAfter` | Money came in after the hold ran out. Check that the vehicle is still free. | มีเงินเข้าหลังจากการกันรถหมดเวลา โปรดตรวจสอบว่ารถยังว่างอยู่ |
| `OrderActions.money.nothingReserved` | No vehicle is reserved. Reserve the order first. | ยังไม่ได้จองรถ โปรดจองคำสั่งซื้อก่อน |
| `Customers.field.passport_number` | Passport number | เลขหนังสือเดินทาง |
| `Customers.form.problem.numberLetters` | Use only the letters A to Z, digits, spaces, / and -. | ใช้ได้เฉพาะตัวอักษร A ถึง Z ตัวเลข เว้นวรรค / และ - |
| `Customers.merge.photos` | {count, plural, one {# document photo moves} other {# document photos move}}. | {count, plural, other {ย้ายรูปเอกสาร # รูป}} |
| `Customers.merge.whichNumber` | Which passport number stays? | จะเก็บเลขหนังสือเดินทางไหนไว้ |
| `Customers.merge.numberOf` | {number}, {name} | {number}, {name} |
| `Customers.merge.numberUnreadable` | {name}: this number can't be read any more | {name}: อ่านเลขนี้ไม่ได้แล้ว |
| `Customers.merge.numberOther` | The other number will be lost. | อีกเลขหนึ่งจะหายไป |
| `Customers.merge.numberNeeded` | Choose which passport number stays. | โปรดเลือกว่าจะเก็บเลขหนังสือเดินทางไหนไว้ |
| `Customers.merge.notShown` | can't be shown here | แสดงที่นี่ไม่ได้ |
| `Customers.merge.numberChanged` | {name}'s passport number was changed. Check it. | เลขหนังสือเดินทางของ {name} ถูกเปลี่ยนไปแล้ว โปรดตรวจสอบ |
| `Customers.delete.erased.number` | The passport number | เลขหนังสือเดินทาง |
| `Customers.delete.erased.photos` | {count, plural, one {# document photo} other {# document photos}}, from Google Drive too | รูปเอกสาร {count, plural, other {# รูป}} รวมถึงใน Google Drive |
| `Customers.delete.filesLeft` | {count, plural, one {# photo is} other {# photos are}} being deleted from Google Drive. | กำลังลบรูปออกจาก Google Drive อีก {count, plural, other {# รูป}} |
| `Customers.delete.filesLeftLink` | See what is left in Settings | ดูรูปที่ยังเหลือในการตั้งค่า |
| `Customers.delete.filesLeftUnknown` | We couldn't check whether photos are still in Google Drive. | ตรวจสอบไม่ได้ว่ายังมีรูปเหลืออยู่ใน Google Drive หรือไม่ |
| `Customers.number.unreadable` | Can't be read, type it again. | อ่านเลขนี้ไม่ได้ โปรดพิมพ์ใหม่ |
| `Customers.number.failed` | The passport number couldn't be read. Refresh the page. | อ่านเลขหนังสือเดินทางไม่สำเร็จ โปรดโหลดหน้าใหม่ |
| `Customers.number.help` | As printed in the passport. You can leave it empty. | ตามที่พิมพ์ในหนังสือเดินทาง ไม่ใส่ก็ได้ |
| `Files.photos.take` | Take photo | ถ่ายรูป |
| `Files.photos.choose` | Choose from phone | เลือกจากโทรศัพท์ |
| `Files.photos.chooseFile` | Choose a file | เลือกไฟล์ |
| `Files.photos.count` | {count, plural, one {# photo} other {# photos}} | {count, plural, other {# รูป}} |
| `Files.photos.waiting` | They are sent when you save the customer. | รูปจะถูกส่งเมื่อบันทึกลูกค้า |
| `Files.photos.removeOne` | Remove {type} | นำ{type}ออก |
| `Files.photos.sending` | Customer saved. Sending photo {number} of {count}… | บันทึกลูกค้าแล้ว กำลังส่งรูปที่ {number} จาก {count}… |
| `Files.photos.notArrived` | {count, plural, one {The customer is saved, but # photo didn't arrive. Add it again on their page.} other {The customer is saved, but # photos didn't arrive. Add them again on their page.}} | บันทึกลูกค้าแล้ว แต่มี {count, plural, other {# รูป}}ที่ส่งไม่ถึง โปรดเพิ่มอีกครั้งในหน้าของลูกค้า |
| `Files.photos.notArrivedOne` | {type}: {why} | {type} สาเหตุ: {why} |
| `Files.photos.openCustomer` | Open the customer | เปิดหน้าลูกค้า |
| `Files.photos.listFailed` | The photos couldn't be read. Refresh the page. | อ่านรูปไม่ได้ โปรดโหลดหน้าใหม่ |
| `Reports.holding.title` | Canceled orders that still hold money | คำสั่งซื้อที่ยกเลิกแล้วแต่ยังมีเงินค้างอยู่ |
| `Reports.cashOut.note` | Only cash from the drawer, so never take this off a profit. | เฉพาะเงินสดจากลิ้นชักเท่านั้น อย่านำยอดนี้ไปหักจากกำไร |

Moto Mangos, `apps/marketplace/messages/th.json`:

| Where | English | ไทย |
| --- | --- | --- |
| `Login.tooManyTries` | Too many tries. Wait 15 minutes, or sign in another way. | ลองหลายครั้งเกินไป โปรดรอ 15 นาที หรือเข้าสู่ระบบด้วยวิธีอื่น |
| `Login.confirmTitle` | Sign in to Moto Mangos | เข้าสู่ระบบ Moto Mangos |
| `Login.confirmIntro` | Press the button to finish signing in. | กดปุ่มเพื่อเข้าสู่ระบบให้เสร็จ |
| `Login.confirmButton` | Sign in | เข้าสู่ระบบ |

## The customer's page and the agreement on an order (25 Dec 2026)

New Thai in `apps/platform/messages/th.json`, a draft for Korn. `AgreementPage` is read by customers. `Settings.agreement.notUsedYet` is gone.

| Key | English | Thai |
| --- | --- | --- |
| `Settings.agreement.live` | Every save counts at once: the next customer reads and signs the newest text. "Give to customer" is on each order. | ทุกครั้งที่บันทึกจะมีผลทันที ลูกค้ารายต่อไปจะอ่านและเซ็นข้อความล่าสุด ปุ่ม "ส่งให้ลูกค้าเซ็น" อยู่ในแต่ละออเดอร์ |
| `Settings.agreement.handOver` | Before you hand over the device, close what the customer shouldn't see. If you want to hold the page on the screen, use app pinning on Android or Guided Access on iPhone and iPad. | ก่อนส่งอุปกรณ์ให้ลูกค้า ให้ปิดสิ่งที่ลูกค้าไม่ควรเห็น หากต้องการล็อกหน้านี้ไว้บนหน้าจอ ให้ใช้การปักหมุดแอปบน Android หรือการเข้าถึงแบบมีผู้ช่วยเหลือ (Guided Access) บน iPhone และ iPad |
| `Settings.agreement.legalName` | Your shop's legal name and address stand at the top of the agreement. | ชื่อตามกฎหมายและที่อยู่ของร้านจะแสดงที่ด้านบนของสัญญา |
| `Settings.agreement.toPapers` | Fill them in under Settings › Papers | กรอกได้ที่ การตั้งค่า › เอกสาร |
| `AgreementPage.title` | Rental agreement | สัญญาเช่า |
| `AgreementPage.language` | Language | ภาษา |
| `AgreementPage.readAll` | Read all | อ่านทั้งหมด |
| `AgreementPage.showLess` | Show less | แสดงน้อยลง |
| `AgreementPage.optional` | optional | ไม่บังคับ |
| `AgreementPage.chooseCountry` | Choose a country | เลือกประเทศ |
| `AgreementPage.notRight` | Not right? Tell the staff. | ข้อมูลไม่ถูกต้องใช่ไหม โปรดแจ้งพนักงาน |
| `AgreementPage.tapToSign` | Tap to sign | แตะเพื่อเซ็นชื่อ |
| `AgreementPage.signAgain` | Sign again | เซ็นใหม่ |
| `AgreementPage.dialog` | Sign here with your finger | ใช้นิ้วเซ็นชื่อที่นี่ |
| `AgreementPage.clear` | Clear | ล้าง |
| `AgreementPage.done` | Done | เสร็จแล้ว |
| `AgreementPage.sign` | Sign | เซ็นสัญญา |
| `AgreementPage.sending` | Sending… | กำลังส่ง… |
| `AgreementPage.problem.read` | Please read this and tick it. | โปรดอ่านแล้วทำเครื่องหมาย |
| `AgreementPage.problem.detail` | Please fill this in. | โปรดกรอกข้อมูลนี้ |
| `AgreementPage.problem.tick` | Please tick this to sign. | โปรดทำเครื่องหมายก่อนเซ็นชื่อ |
| `AgreementPage.problem.cover` | Please answer this question. | โปรดตอบคำถามนี้ |
| `AgreementPage.problem.signature` | Please sign here. | โปรดเซ็นชื่อที่นี่ |
| `AgreementPage.problem.tooLong` | This is too long: at most {most} letters. | ยาวเกินไป ใส่ได้ไม่เกิน {most} ตัวอักษร |
| `AgreementPage.problem.email` | Please check the email address. | โปรดตรวจสอบอีเมล |
| `AgreementPage.problem.form` | Please check this. | โปรดตรวจสอบข้อมูลนี้ |
| `AgreementPage.problem.letters` | Please don't use {letters}. | โปรดอย่าใช้ {letters} |
| `AgreementPage.problem.lettersName` | Please don't use {letters}. Write it as in the passport. | โปรดอย่าใช้ {letters} เขียนให้ตรงกับหนังสือเดินทาง |
| `AgreementPage.problem.print` | This can't be printed. Please write it another way. | พิมพ์ข้อความนี้ไม่ได้ โปรดเขียนแบบอื่น |
| `AgreementPage.problem.tooSmall` | Please sign a little larger. | โปรดเซ็นชื่อให้ใหญ่ขึ้นอีกนิด |
| `AgreementPage.said.signedOut` | Please give the device to the staff. | โปรดส่งอุปกรณ์ให้พนักงาน |
| `AgreementPage.said.signInHint` | After signing in, come back to this page. Everything typed is still here. | เมื่อเข้าสู่ระบบแล้ว ให้กลับมาที่หน้านี้ ข้อมูลที่กรอกไว้ยังอยู่ครบ |
| `AgreementPage.said.signIn` | Staff: sign in again | พนักงาน: เข้าสู่ระบบอีกครั้ง |
| `AgreementPage.said.notAllowed` | Nothing was signed. The person signed in here can't give agreements. Please tell the staff. | ยังไม่ได้เซ็นสัญญา ผู้ที่เข้าสู่ระบบอยู่ไม่มีสิทธิ์ให้ลูกค้าเซ็นสัญญา โปรดแจ้งพนักงาน |
| `AgreementPage.said.wrongAddress` | Nothing was signed. This page wasn't opened at the shop's own address. Please tell the staff. | ยังไม่ได้เซ็นสัญญา หน้านี้ไม่ได้เปิดจากที่อยู่เว็บของร้าน โปรดแจ้งพนักงาน |
| `AgreementPage.said.bad` | Nothing was signed. Please tell the staff. | ยังไม่ได้เซ็นสัญญา โปรดแจ้งพนักงาน |
| `AgreementPage.said.tryAgain` | Nothing was signed. This booking is busy. Please try again. | ยังไม่ได้เซ็นสัญญา มีผู้อื่นกำลังใช้การจองนี้อยู่ โปรดลองอีกครั้ง |
| `AgreementPage.said.unknown` | We don't know yet whether it arrived. | เรายังไม่ทราบว่าข้อมูลส่งถึงแล้วหรือไม่ |
| `AgreementPage.said.unknownStaff` | Please tell the staff. | โปรดแจ้งพนักงาน |
| `AgreementPage.said.termsChanged` | The shop has new terms. Please read them again. | ร้านมีเงื่อนไขใหม่ โปรดอ่านอีกครั้ง |
| `AgreementPage.said.again` | Try again | ลองอีกครั้ง |
| `AgreementPage.end.signed` | Thank you. Please give the device back. | ขอบคุณ โปรดส่งอุปกรณ์คืน |
| `AgreementPage.end.orderChanged` | Something on this booking was changed. Please give the device back. | มีการเปลี่ยนแปลงในการจองนี้ โปรดส่งอุปกรณ์คืน |
| `AgreementPage.end.nothing` | Nothing was signed. | ยังไม่ได้เซ็นสัญญา |
| `AgreementPage.end.keyUsed` | Something was signed already. Please give the device to the staff. | มีการเซ็นสัญญาไปแล้ว โปรดส่งอุปกรณ์ให้พนักงาน |
| `AgreementPage.end.continue` | Staff: continue | พนักงาน: ดำเนินการต่อ |
| `Agreements.title` | Agreement | สัญญา |
| `Agreements.notSigned` | Not signed yet | ยังไม่ได้เซ็น |
| `Agreements.signedBy` | Signed by {name} | เซ็นโดย {name} |
| `Agreements.toCheck` | To check | รอตรวจสอบ |
| `Agreements.check` | Check and save | ตรวจสอบและบันทึก |
| `Agreements.at` | Signed {time} | เซ็นเมื่อ {time} |
| `Agreements.givenBy` | Given by {name} | ผู้ให้เซ็น: {name} |
| `Agreements.dates` | {from} to {to} | {from} ถึง {to} |
| `Agreements.total` | Total {amount} | รวม {amount} |
| `Agreements.cover.yes` | Cover: Yes | ความคุ้มครอง: รับ |
| `Agreements.cover.no` | Cover: No | ความคุ้มครอง: ไม่รับ |
| `Agreements.cover.on_order` | Cover: on the order | ความคุ้มครอง: มีในออเดอร์แล้ว |
| `Agreements.open` | Open | เปิด |
| `Agreements.older` | Signed before | ที่เซ็นไว้ก่อนหน้า |
| `Agreements.give` | Give to customer | ส่งให้ลูกค้าเซ็น |
| `Agreements.noCustomer` | An agreement needs a customer. | ต้องมีลูกค้าก่อนจึงจะทำสัญญาได้ |
| `Agreements.addCustomer` | Add customer | เพิ่มลูกค้า |
| `Agreements.cantAdd` | This order has no customer, and one can't be added after pickup. | ออเดอร์นี้ไม่มีลูกค้า และเพิ่มลูกค้าหลังรับรถแล้วไม่ได้ |
| `Agreements.noneCantAdd` | This order has no customer, so no agreement can be given. | ออเดอร์นี้ไม่มีลูกค้า จึงทำสัญญาไม่ได้ |
| `Agreements.refused.order_canceled` | This order is canceled, so no agreement can be given. | ออเดอร์นี้ถูกยกเลิกแล้ว จึงทำสัญญาไม่ได้ |
| `Agreements.refused.customer_deleted` | This order's customer was deleted, so no agreement can be given. | ลูกค้าของออเดอร์นี้ถูกลบแล้ว จึงทำสัญญาไม่ได้ |
| `Agreements.refused.hold_expired` | The hold on this order has run out, so nothing can be signed now. Reserve the order again, then give the agreement. | การกันรถของออเดอร์นี้หมดเวลาแล้ว จึงยังเซ็นสัญญาไม่ได้ โปรดจองออเดอร์อีกครั้ง แล้วส่งสัญญาให้ลูกค้า |
| `AgreementPage.end.holdExpired` | Staff: the hold on this order has run out. Reserve the order again, then give the agreement again. | พนักงาน: การกันรถของออเดอร์นี้หมดเวลาแล้ว โปรดจองออเดอร์อีกครั้ง แล้วให้ลูกค้าเซ็นสัญญาใหม่ |
| `Agreements.refused.other` | No agreement can be given for this order now. | ตอนนี้ทำสัญญาสำหรับออเดอร์นี้ไม่ได้ |
| `Agreements.unread` | The agreements couldn't be read. Load the page again. | อ่านข้อมูลสัญญาไม่ได้ โปรดโหลดหน้านี้ใหม่ |
| `Agreements.noPlate` | No plate chosen for {names}. Give it anyway? | ยังไม่ได้เลือกทะเบียนสำหรับ {names} ต้องการให้เซ็นเลยไหม |
| `Agreements.giveAnyway` | Give anyway | ให้เซ็นเลย |
| `Agreements.back` | Back | กลับ |
| `Agreements.pickupNone` | No signed agreement | ยังไม่มีสัญญาที่เซ็นแล้ว |
| `Agreements.toOrder` | Back to the order | กลับไปที่ออเดอร์ |
| `Agreements.notFound` | This agreement isn't there. | ไม่พบสัญญานี้ |
| `Agreements.notAllowed` | Your role can't open agreements. | บทบาทของคุณเปิดดูสัญญาไม่ได้ |
| `Agreements.signedTitle` | Signed agreement | สัญญาที่เซ็นแล้ว |
| `Agreements.erased` | This customer was deleted: phone, email, address and signature are gone. | ลูกค้ารายนี้ถูกลบแล้ว: ไม่มีโทรศัพท์ อีเมล ที่อยู่ และลายเซ็นแล้ว |
| `Agreements.empty` | empty | ว่าง |
| `Agreements.checkPage.title` | Check and save | ตรวจสอบและบันทึก |
| `Agreements.checkPage.intro` | The customer typed something that isn't in their record. Tick what to save. | ลูกค้ากรอกข้อมูลที่ไม่ตรงกับในระบบ เลือกข้อมูลที่ต้องการบันทึก |
| `Agreements.checkPage.now` | In the record | ในระบบ |
| `Agreements.checkPage.typed` | Signed | ที่เซ็นไว้ |
| `Agreements.checkPage.save` | Save: {field} | บันทึก: {field} |
| `Agreements.checkPage.field.name` | Name | ชื่อ |
| `Agreements.checkPage.field.nationality` | Nationality | สัญชาติ |
| `Agreements.checkPage.field.phone` | Phone | โทรศัพท์ |
| `Agreements.checkPage.field.email` | Email | อีเมล |
| `Agreements.checkPage.field.address` | Local address | ที่พักระหว่างเช่า |
| `Agreements.checkPage.name` | Another person? Make a new order for them. Don't save the name here. | เป็นคนละคนใช่ไหม ให้สร้างออเดอร์ใหม่ให้เขา อย่าบันทึกชื่อที่นี่ |
| `Agreements.checkPage.emptied` | The customer left this empty. Tick it only if the record should be empty too. | ลูกค้าเว้นช่องนี้ว่างไว้ เลือกเฉพาะเมื่อต้องการให้ในระบบว่างด้วย |
| `Agreements.checkPage.done` | Done | เสร็จแล้ว |
| `Agreements.checkPage.working` | Saving… | กำลังบันทึก… |
| `Agreements.checkPage.nothing` | There is nothing to check here. | ไม่มีข้อมูลที่ต้องตรวจสอบ |
| `Agreements.checkPage.refusal.stale` | Somebody changed this customer meanwhile. Nothing was saved. Look at both again, then press Done. | มีคนแก้ไขข้อมูลลูกค้ารายนี้ในระหว่างนี้ ยังไม่ได้บันทึก โปรดดูทั้งสองฝั่งอีกครั้ง แล้วกดเสร็จแล้ว |
| `Agreements.checkPage.refusal.try_again` | This customer is busy. Nothing was saved. Please try again. | ข้อมูลลูกค้ารายนี้กำลังถูกใช้งาน ยังไม่ได้บันทึก โปรดลองอีกครั้ง |
| `Agreements.checkPage.refusal.not_allowed` | Your role can't save this. | บทบาทของคุณบันทึกข้อมูลนี้ไม่ได้ |
| `Agreements.checkPage.refusal.gone` | This customer was merged or deleted. Nothing was saved. Go back to the order. | ลูกค้ารายนี้ถูกรวมหรือถูกลบแล้ว ยังไม่ได้บันทึก โปรดกลับไปที่ออเดอร์ |
| `Agreements.checkPage.refusal.not_checked` | The customer was saved, but the agreement still says To check. Please press Done again. | บันทึกข้อมูลลูกค้าแล้ว แต่สัญญายังขึ้นว่ารอตรวจสอบ โปรดกดเสร็จแล้วอีกครั้ง |
| `Agreements.checkPage.refusal.no_answer` | No answer came back. It may have been saved. Please press Done again. | ไม่ได้รับคำตอบ ข้อมูลอาจถูกบันทึกแล้ว โปรดกดเสร็จแล้วอีกครั้ง |
| `Agreements.checkPage.refusal.unread` | This customer's record couldn't be read. Load the page again. | อ่านประวัติของลูกค้ารายนี้ไม่ได้ โปรดโหลดหน้านี้อีกครั้ง |
| `Agreements.checkPage.refusal.other` | Nothing was saved. Please try again. | ยังไม่ได้บันทึก โปรดลองอีกครั้ง |

The page's own words, part of what is signed (`apps/platform/lib/agreement/words/v2.ts`). **Please review these before any shop uses the page: once an agreement is signed they can't be edited, only replaced by a new version.**

| Key | English | Thai |
| --- | --- | --- |
| `title` | Rental agreement | สัญญาเช่า |
| `order` | Order {number} | ออเดอร์ {number} |
| `details` | Your details | ข้อมูลของคุณ |
| `notice` | Privacy notice | ประกาศความเป็นส่วนตัว |
| `read` | I have read it | ฉันอ่านแล้ว |
| `name` | Name | ชื่อ |
| `nationality` | Nationality | สัญชาติ |
| `phone` | Phone | โทรศัพท์ |
| `email` | Email | อีเมล |
| `address` | Where you are staying (hotel or address) | ที่พักระหว่างเช่า |
| `rental` | Your rental | รายการเช่าของคุณ |
| `plate` | Plate | ทะเบียน |
| `frame` | Frame number | หมายเลขตัวถัง |
| `pickup` | Pickup | รับรถ |
| `return` | Return | คืนรถ |
| `place` | Place | สถานที่ |
| `also` | Also with this booking | รายการอื่นในการจองนี้ |
| `quantity` | {count} × {name} | {count} × {name} |
| `price` | Price | ราคา |
| `extra` | Extra charge | ค่าใช้จ่ายเพิ่มเติม |
| `credit` | Credit | เครดิต |
| `creditFor` | Credit, {name} | เครดิต, {name} |
| `fee` | Booking fee | ค่าธรรมเนียมการจอง |
| `vat` | VAT | ภาษีมูลค่าเพิ่ม |
| `total` | Total | รวม |
| `deposit` | Deposit | เงินมัดจำ |
| `terms` | Terms | เงื่อนไข |
| `ticks` | Please confirm | โปรดยืนยัน |
| `cover` | Please choose | โปรดเลือก |
| `coverVehicles` | Your answer counts for all {count} vehicles on this booking. Want it for one only? Ask the staff before you sign. | คำตอบของคุณใช้กับรถทั้ง {count} คันในการจองนี้ หากต้องการเพียงคันเดียว โปรดแจ้งพนักงานก่อนเซ็นชื่อ |
| `coverOnOrder` | Cover is already part of this booking. | การจองนี้รวมความคุ้มครองไว้แล้ว |
| `sign` | Date and signature | วันที่และลายเซ็น |
| `date` | Date | วันที่ |
| `answerTotal` | Your answer above doesn't change this total. | คำตอบของคุณด้านบนไม่ทำให้ยอดรวมนี้เปลี่ยนแปลง |
| `signature` | Signature | ลายเซ็น |

Help, new article: `docs/help/th/orders/sign-the-rental-agreement.md`.

## The agreement's PDF (25 Dec 2026)

Drafts for Korn. `AgreementPdf` is read by staff. The second table is printed on the agreement (`apps/platform/lib/agreement/words/pdf-v2.ts`) and can't be edited once one was signed.

| Key | English | Thai |
| --- | --- | --- |
| `AgreementPdf.show` | Show PDF | ดู PDF |
| `AgreementPdf.toSign` | Print, to sign by hand | พิมพ์ไว้เซ็นด้วยปากกา |
| `AgreementPdf.toSignIn` | Print, to sign by hand ({language}) | พิมพ์ไว้เซ็นด้วยปากกา ({language}) |
| `AgreementPdf.en` | English | อังกฤษ |
| `AgreementPdf.th` | Thai | ไทย |
| `AgreementPdf.newTab` | opens in a new tab | เปิดในแท็บใหม่ |
| `AgreementPdf.notFound` | This agreement isn't in your shop, or your role can't open it. | ไม่พบสัญญานี้ในร้านของคุณ หรือตำแหน่งของคุณเปิดไม่ได้ |
| `AgreementPdf.failed` | This agreement can't be shown right now. Try again in a moment. | ตอนนี้แสดงสัญญานี้ไม่ได้ ลองอีกครั้งในอีกสักครู่ |
| `AgreementPdf.refused.order_canceled` | This order is canceled, so there is nothing to sign. | ออเดอร์นี้ถูกยกเลิกแล้ว จึงไม่มีอะไรให้เซ็น |
| `AgreementPdf.refused.hold_expired` | The hold on this order has run out. Reserve the order again, then print this. | การกันรถของออเดอร์นี้หมดเวลาแล้ว โปรดจองออเดอร์อีกครั้งแล้วจึงพิมพ์ |
| `AgreementPdf.refused.no_customer` | Add the customer to the order first. | เพิ่มลูกค้าในออเดอร์ก่อน |
| `AgreementPdf.refused.customer_deleted` | This customer's details were deleted, so there is nothing to sign. | ข้อมูลของลูกค้ารายนี้ถูกลบแล้ว จึงไม่มีอะไรให้เซ็น |
| `AgreementPdf.refused.no_terms` | Your shop has no agreement yet. The owner can write one in Settings. | ร้านของคุณยังไม่มีสัญญา เจ้าของร้านเขียนได้ในตั้งค่าร้าน |

| Key | English | Thai |
| --- | --- | --- |
| `notSigned` | To be signed by hand. Not signed yet. | สำหรับเซ็นด้วยปากกา ยังไม่ได้เซ็นชื่อ |
| `printed` | Printed on ${date} | พิมพ์เมื่อ ${date} |
| `times` | All times are local (${zone}). | เวลาทั้งหมดเป็นเวลาท้องถิ่น (${zone}) |
| `version` | Terms, version ${version} | เงื่อนไข ฉบับที่ ${version} |
| `onDevice` | Signed with a finger on the shop's device. | เซ็นด้วยนิ้วบนอุปกรณ์ของร้าน |
| `erased` | Erased | ลบแล้ว |
| `erasedOn` | The signature, phone, email and address were erased on ${date}, when the shop deleted this customer's details. | ลายเซ็น โทรศัพท์ อีเมล และที่พัก ถูกลบเมื่อ ${date} เนื่องจากร้านลบข้อมูลของลูกค้ารายนี้ |
| `signMeans` | ${sign} stands for a letter that can't be printed here. | ${sign} แทนตัวอักษรที่พิมพ์ที่นี่ไม่ได้ |

## The X that removes a line (25 Dec 2026)

New or changed Thai in `apps/platform/messages/th.json`, a draft for Korn. `OrderPage.rentalAction.cancel_rental` ("Cancel rental") is gone: the X took its place. The four refusals with an older row above, and the History word, say "remove" now: this row counts. {name} is a bike or a helmet, with its plate.

| Key | English | Thai |
| --- | --- | --- |
| `OrderPage.lines.remove` | Remove {name} | ลบ {name} |
| `OrderPage.lines.removed` | {name} removed. | ลบ {name} แล้ว |
| `OrderActions.refusal.no_answer_cancel_closed` | We couldn't tell whether it was saved: no answer came back. Look at the lines of the order. | ไม่ทราบว่าบันทึกแล้วหรือไม่ เพราะไม่ได้รับคำตอบกลับ โปรดดูรายการในคำสั่งซื้อ |
| `OrderChanges.cancelRental.title` | Remove {name} | ลบ {name} |
| `OrderChanges.cancelRental.intro` | Only this line leaves the order; the rest stays. | ลบเฉพาะรายการนี้ ส่วนอื่นของออเดอร์ยังอยู่ |
| `OrderChanges.cancelRental.extras` | Removed with it: {names}. | ลบไปพร้อมกัน: {names} |
| `OrderChanges.cancelRental.dearer` | Removing it makes this order {amount} more expensive. | การลบรายการนี้ทำให้ยอดของคำสั่งซื้อเพิ่มขึ้น {amount} |
| `OrderChanges.cancelRental.noFigures` | The new total couldn't be worked out: no answer came back. Nothing is removed. | คำนวณยอดรวมใหม่ไม่ได้ เพราะไม่ได้รับคำตอบกลับ ยังไม่มีการลบ |
| `OrderChanges.cancelRental.confirm` | Remove | ลบ |
| `OrderChanges.cancelRental.holdStays` | The card hold stays open. {amount} is still asked. | การกันวงเงินบัตรจะยังคงอยู่ และยังต้องมีเงินมัดจำ {amount} |
| `OrderChanges.cancelRental.staffCharge` | {count, plural, one {An extra charge of {amount} for it stays.} other {Extra charges of {amount} for it stay.}} | {count, plural, one {ค่าใช้จ่ายเพิ่มเติม {amount} ของรายการนี้จะยังอยู่} other {ค่าใช้จ่ายเพิ่มเติม {amount} ของรายการนี้จะยังอยู่}} |
| `OrderChanges.cancelRental.staffChargeRemove` | {count, plural, one {You can remove it under Charges.} other {You can remove them under Charges.}} | {count, plural, other {นำออกได้ที่รายการเรียกเก็บ}} |
| `OrderChanges.cancelRental.depositBack` | {amount} of the deposit goes back to the customer. Give it back under Security deposit. | ต้องคืนเงินมัดจำ {amount} ให้ลูกค้า คืนได้ที่หัวข้อเงินมัดจำ |
| `OrderActions.refusal.not_cancellable_line` | This line can't be removed: it is out or returned, or the order is closed. | ลบรายการนี้ไม่ได้ เพราะรับรถแล้ว คืนแล้ว หรือคำสั่งซื้อปิดแล้ว |
| `OrderActions.refusal.rental_canceled` | This line is removed already. Nothing more was changed. | รายการนี้ถูกลบไปแล้ว ไม่มีการเปลี่ยนแปลงเพิ่มเติม |
| `OrderActions.refusal.total_changed_cancel` | Something on this order changed after these figures were shown (a price, a coupon or a payment). Nothing was removed: check the new figures, then confirm again. | มีการเปลี่ยนแปลงในคำสั่งซื้อนี้หลังจากที่แสดงยอด (ราคา คูปอง หรือการชำระเงิน) จึงไม่ได้ลบรายการใด โปรดตรวจสอบยอดใหม่แล้วยืนยันอีกครั้ง |
| `OrderActions.refusal.status_changed_cancel` | The order's status changed (its hold may have run out), so nothing was removed. Check the order, then remove it again. | สถานะของคำสั่งซื้อเปลี่ยนไป (การกันรถอาจหมดเวลา) จึงไม่ได้ลบรายการใด โปรดตรวจสอบคำสั่งซื้อแล้วกดลบอีกครั้ง |
| `OrderActions.refusal.hold_expired_cancel` | The hold ran out, so nothing was removed. The order is a draft now: remove it again if you still want to. | การกันรถหมดเวลาแล้ว จึงไม่ได้ลบรายการใด คำสั่งซื้อกลับเป็นแบบร่าง หากยังต้องการลบ โปรดกดลบอีกครั้ง |
| `OrderActions.history.event.cancel_rental` | Removed from the order | ลบออกจากคำสั่งซื้อ |

Help, rewritten: `docs/help/th/orders/cancel-a-rental-or-order.md` (its title is now "ลบรายการหรือยกเลิกออเดอร์").

## The list of bikes (25 Dec 2026)

New or changed Thai in `apps/platform/messages/th.json`, a draft for Korn. The list opens at a rental's plate before pickup, and at a line's bike on New order. It replaces the window behind Change bike, so of the section "Order follow-ups" above only `OrderChanges.assign.title` is left of the `OrderChanges.assign` lines. This list also says รถ for a bike, like the rest of the app.

| Key | English | Thai |
| --- | --- | --- |
| `BikeList.search` | Search by plate | ค้นหาจากทะเบียน |
| `BikeList.list` | Bikes | รถ |
| `BikeList.any` | The best free one | คันที่ว่างและเหมาะที่สุด |
| `BikeList.loading` | Loading the bikes… | กำลังโหลดรายการรถ… |
| `BikeList.free` | free | ว่าง |
| `BikeList.onThisOrder` | on this order | อยู่ในคำสั่งซื้อนี้ |
| `BikeList.chosen` | chosen | เลือกอยู่ |
| `BikeList.order` | on <link>#{number}</link> until {time} | อยู่ใน <link>#{number}</link> ถึง {time} |
| `BikeList.orderOpen` | on <link>#{number}</link> | อยู่ใน <link>#{number}</link> |
| `BikeList.late` | out on <link>#{number}</link>, due back {date} | ออกไปกับ <link>#{number}</link> กำหนดคืน {date} |
| `BikeList.lateWord` | late | เกินกำหนด |
| `BikeList.workshop` | in the workshop | กำลังซ่อม |
| `BikeList.workshopUntil` | in the workshop until {date} | กำลังซ่อมถึง {date} |
| `BikeList.thisOrder` | on this order already | อยู่ในคำสั่งซื้อนี้แล้ว |
| `BikeList.otherLine` | on another line of this order | อยู่ในรายการอื่นของคำสั่งซื้อนี้ |
| `BikeList.notAvailable` | not available | ใช้ไม่ได้ |
| `BikeList.noPlate` | No plate yet | ยังไม่มีทะเบียน |
| `BikeList.openOrder` | Order #{number} | คำสั่งซื้อ #{number} |
| `BikeList.openOrderNewTab` | Order #{number}, opens in a new tab | คำสั่งซื้อ #{number} เปิดในแท็บใหม่ |
| `BikeList.gone` | {plate} is no longer in the fleet. Choose another. | {plate} ไม่อยู่ในรายการรถของร้านแล้ว กรุณาเลือกคันอื่น |
| `BikeList.goneNoPlate` | This order's bike is no longer in the fleet. Choose another. | รถของคำสั่งซื้อนี้ไม่อยู่ในรายการรถของร้านแล้ว กรุณาเลือกคันอื่น |
| `BikeList.noneFree` | None is free for these dates. | ไม่มีคันว่างในช่วงวันนี้ |
| `BikeList.empty` | There is no bike of this model at this place. | ไม่มีรถรุ่นนี้ที่สาขานี้ |
| `BikeList.noMatch` | No bike with this plate. | ไม่พบรถที่มีทะเบียนนี้ |
| `BikeList.faster` | Somebody was faster. Choose another bike. | มีคนเลือกคันนี้ไปก่อนแล้ว กรุณาเลือกคันอื่น |
| `BikeList.lost` | No answer came back. Press the bike again: that does no harm. | ไม่ได้รับคำตอบกลับ กดเลือกคันเดิมอีกครั้งได้ ไม่มีผลเสีย |
| `BikeList.readAgain` | Load again | โหลดอีกครั้ง |
| `BikeList.found` | {count, plural, one {# bike} other {# bikes}} | {count, plural, other {# คัน}} |
| `BikeList.change` | {plate}, change bike | {plate} เปลี่ยนรถ |
| `BikeList.assign` | Assign a bike | ระบุรถ |
| `BikeList.choose` | {plate}, choose a bike | {plate} เลือกรถ |
| `FreeCount.freeNowSet` | {count} free now: set it with “Assign a bike”. | ตอนนี้ว่าง {count} เลือกรถได้ที่ปุ่ม “ระบุรถ” |

Help, `docs/help/th/`: `orders/swap-a-vehicle.md` (the part before pickup, rewritten), and a sentence or two in `orders/create-an-order.md`, `orders/pick-up-a-rental.md` and `calendar/vehicle-timeline.md`.

## The order page: online payments (25 Dec 2026)

Branch `platform/payments-engine`. How a payment made on a payment page stands, "Check now", and what needs a person. Seen only by a shop with a payment account.

| Key | English | Thai |
| --- | --- | --- |
| `OnlinePayments.title` | Online payment | การชำระเงินออนไลน์ |
| `OnlinePayments.kind.payment` | Online payment | ชำระเงินออนไลน์ |
| `OnlinePayments.kind.hold` | Hold on the card | กันวงเงินบนบัตร |
| `OnlinePayments.stands.waiting` | Waiting for the customer | รอลูกค้าชำระเงิน |
| `OnlinePayments.stands.checking` | Still checking | กำลังตรวจสอบ |
| `OnlinePayments.stands.paid` | Paid | ชำระแล้ว |
| `OnlinePayments.stands.held` | Held | กันวงเงินแล้ว |
| `OnlinePayments.stands.taken` | Taken from the hold | หักจากวงเงินที่กันไว้แล้ว |
| `OnlinePayments.stands.ended` | Ended | สิ้นสุดแล้ว |
| `OnlinePayments.until` | open until {time} | เปิดถึง {time} |
| `OnlinePayments.notAgain` | Please don't take it again. | กรุณาอย่าเก็บเงินซ้ำ |
| `OnlinePayments.stands.refunded` | Refunded | คืนเงินแล้ว |
| `OnlinePayments.stands.charged_back` | Taken back by the bank | ธนาคารเรียกเงินคืนแล้ว |
| `OnlinePayments.askManager` | Ask a manager. | กรุณาสอบถามผู้จัดการ |
| `OnlinePayments.unread` | The online payments can't be shown right now. | ยังแสดงการชำระเงินออนไลน์ไม่ได้ในขณะนี้ |
| `OnlinePayments.check.button` | Check now | ตรวจสอบตอนนี้ |
| `OnlinePayments.check.working` | Checking… | กำลังตรวจสอบ… |
| `OnlinePayments.check.done` | Checked | ตรวจสอบแล้ว |
| `OnlinePayments.check.refused.not_allowed` | You can't check this payment. | คุณไม่มีสิทธิ์ตรวจสอบการชำระเงินนี้ |
| `OnlinePayments.check.refused.no_answer` | No answer yet. Please don't take the money again. Check again in a few minutes. | ยังไม่ได้รับคำตอบ กรุณาอย่าเก็บเงินซ้ำ และตรวจสอบอีกครั้งในอีกไม่กี่นาที |
| `OnlinePayments.check.refused.try_again` | Someone else was working on this order. Check again. | มีคนอื่นกำลังทำออเดอร์นี้อยู่ กรุณาตรวจสอบอีกครั้ง |
| `OnlinePayments.check.refused.not_written` | Money arrived but couldn't be entered. Mango Works has been told. Please don't take it again. | ได้รับเงินแล้วแต่บันทึกไม่ได้ ระบบแจ้ง Mango Works แล้ว กรุณาอย่าเก็บเงินซ้ำ |
| `OnlinePayments.check.refused.not_understood` | The payment provider's answer can't be read. An owner or manager must look in its Dashboard. Please don't take the money again. | อ่านคำตอบจากผู้ให้บริการชำระเงินไม่ได้ เจ้าของร้านหรือผู้จัดการต้องตรวจสอบใน Dashboard ของผู้ให้บริการ กรุณาอย่าเก็บเงินซ้ำ |
| `OnlinePayments.check.refused.failed` | This couldn't be checked. Mango Works has been told. | ตรวจสอบไม่ได้ ระบบแจ้ง Mango Works แล้ว |
| `OnlinePayments.answerBy` | Answer by {time}. | ตอบภายใน {time} |
| `OnlinePayments.settle.button` | Settled | จัดการแล้ว |
| `OnlinePayments.settle.note` | Note: what was done | หมายเหตุ: จัดการอย่างไร |
| `OnlinePayments.settle.save` | Save | บันทึก |
| `OnlinePayments.settle.working` | Saving… | กำลังบันทึก… |
| `OnlinePayments.settle.cancel` | Cancel | ยกเลิก |
| `OnlinePayments.settle.refused.not_allowed` | Only owners and managers can do this. | เฉพาะเจ้าของร้านและผู้จัดการเท่านั้นที่ทำได้ |
| `OnlinePayments.settle.refused.try_again` | Someone else was working on this. Nothing was saved: try again. | มีคนอื่นกำลังทำรายการนี้อยู่ ยังไม่ได้บันทึก ลองอีกครั้ง |
| `OnlinePayments.settle.refused.failed` | This could not be saved. Try again. | บันทึกไม่ได้ ลองอีกครั้ง |
| `OnlinePayments.settle.refused.no_answer` | No answer came back. It may have been saved: reload this page and look. | ไม่ได้รับคำตอบกลับ อาจบันทึกแล้ว โหลดหน้านี้ใหม่เพื่อดู |
| `OnlinePayments.red.wrong_account` | The payment is in another account. Not entered. | การชำระเงินอยู่ในบัญชีอื่น ยังไม่ได้บันทึก |
| `OnlinePayments.red.wrong_reference` | The payment belongs to something else. Not entered. | การชำระเงินนี้เป็นของรายการอื่น ยังไม่ได้บันทึก |
| `OnlinePayments.red.wrong_site` | Test money and real money are mixed up. Not entered. | เงินทดสอบกับเงินจริงปนกัน ยังไม่ได้บันทึก |
| `OnlinePayments.red.wrong_kind` | A hold where a payment was expected, or the other way round. Not entered. | ได้รับการกันวงเงินแทนการชำระเงิน หรือกลับกัน ยังไม่ได้บันทึก |
| `OnlinePayments.red.wrong_currency` | The payment is in another currency. Not entered. | การชำระเงินเป็นสกุลเงินอื่น ยังไม่ได้บันทึก |
| `OnlinePayments.red.wrong_amount` | Another amount arrived than the page asked for. Entered as it arrived. | ยอดเงินที่ได้รับไม่ตรงกับที่เรียกเก็บ บันทึกตามยอดที่ได้รับแล้ว |
| `OnlinePayments.red.second_page` | Two payment pages were opened for one payment. | มีการเปิดหน้าชำระเงินสองหน้าสำหรับการชำระเงินเดียว |
| `OnlinePayments.red.paid_twice` | The customer paid twice. | ลูกค้าชำระเงินซ้ำสองครั้ง |
| `OnlinePayments.red.paid_too_late` | Paid after the hold on the vehicle ended. The booking is canceled, the money is credit. | ชำระเงินหลังหมดเวลากันรถ การจองถูกยกเลิกแล้ว เงินเป็นเครดิต |
| `OnlinePayments.red.heard_too_late` | Paid in time, but we heard of it too late. The booking is canceled: book it again or refund. | ลูกค้าชำระเงินทันเวลา แต่ระบบทราบช้า การจองถูกยกเลิกแล้ว กรุณาจองใหม่หรือคืนเงิน |
| `OnlinePayments.red.order_canceled` | Money arrived for a canceled order. | ได้รับเงินสำหรับคำสั่งจองที่ยกเลิกแล้ว |
| `OnlinePayments.red.heard_after_a_day` | Entered more than a day after it happened. Tell the bookkeeper. | บันทึกช้ากว่าวันที่เกิดรายการเกินหนึ่งวัน กรุณาแจ้งฝ่ายบัญชี |
| `OnlinePayments.red.refund_failed` | A refund failed. The customer does not have the money. | การคืนเงินไม่สำเร็จ ลูกค้ายังไม่ได้รับเงิน |
| `OnlinePayments.red.refund_not_written` | This much was refunded at the provider and doesn't fit into the order. | มีการคืนเงินผ่านผู้ให้บริการจำนวนนี้ ซึ่งบันทึกในคำสั่งจองไม่ได้ |
| `OnlinePayments.red.chargeback` | The customer's bank disputes the payment. Answer before the date. | ธนาคารของลูกค้าปฏิเสธรายการชำระเงิน กรุณาตอบก่อนวันที่กำหนด |
| `OnlinePayments.red.chargeback_lost` | The dispute is lost. The money stays gone. | แพ้ข้อโต้แย้ง เงินจำนวนนี้จะไม่ได้คืน |
| `OnlinePayments.red.chargeback_not_written` | This much was taken back and doesn't fit into the order. | เงินจำนวนนี้ถูกเรียกคืน แต่บันทึกในคำสั่งจองไม่ได้ |
| `OnlinePayments.red.return_not_written` | Money came back to us (from a dispute or a failed refund) and couldn't be entered. | มีเงินกลับเข้ามา (จากข้อโต้แย้งหรือการคืนเงินที่ไม่สำเร็จ) แต่บันทึกไม่ได้ |
| `OnlinePayments.red.hold_not_written` | What was taken from the hold or let go couldn't be entered. Compare it with what staff entered. | ยอดที่หักหรือปล่อยจากวงเงินที่กันไว้บันทึกไม่ได้ กรุณาตรวจสอบกับที่พนักงานบันทึก |
| `OnlinePayments.red.not_understood` | The payment provider's answer can't be read. Look in its Dashboard. | อ่านคำตอบจากผู้ให้บริการชำระเงินไม่ได้ กรุณาตรวจสอบใน Dashboard ของผู้ให้บริการ |
| `OnlinePayments.red.hold_missing` | A hold on the card couldn't be entered. No money has moved. | บันทึกการกันวงเงินบนบัตรไม่ได้ ยังไม่มีการตัดเงิน |
| `OnlinePayments.red.other` | Something about this payment needs a look. | มีเรื่องเกี่ยวกับการชำระเงินนี้ที่ต้องตรวจสอบ |

## Online booking, part 3: the booking page and its settings (25 Dec 2026)

Branch `platform/booking-page`. `Book` is what a shop's customers read on /book/<shop>, on their phone. The time between and the notice moved from Booking rules to Online booking.

| Key | English | Thai |
| --- | --- | --- |
| `Settings.nav.onlineBooking` | Online booking | จองออนไลน์ |
| `Settings.onlineBooking.title` | Online booking | จองออนไลน์ |
| `Settings.onlineBooking.intro` | Your own page, where customers book a bike by themselves. | หน้าของร้านคุณเอง ที่ลูกค้าจองรถได้ด้วยตัวเอง |
| `Settings.onlineBooking.filledIn` | Filled in for you. It counts once you press Save. | ใส่ไว้ให้แล้ว จะมีผลเมื่อกดบันทึก |
| `Settings.onlineBooking.page.title` | Your booking page | หน้าจองของร้าน |
| `Settings.onlineBooking.page.on` | Take bookings online | รับจองออนไลน์ |
| `Settings.onlineBooking.page.onHelp` | A booking is confirmed at once when a bike is free. You confirm nothing. | ถ้ามีรถว่าง การจองจะยืนยันทันที ร้านไม่ต้องกดยืนยัน |
| `Settings.onlineBooking.page.onHelpPaid` | A booking is confirmed once it is paid. You confirm nothing. | การจองจะยืนยันเมื่อลูกค้าจ่ายเงินแล้ว ร้านไม่ต้องกดยืนยัน |
| `Settings.onlineBooking.page.notOpen` | Booking pages aren't open here yet. You can already fill in the rest. | หน้าจองยังไม่เปิดให้ใช้ที่นี่ แต่กรอกส่วนที่เหลือไว้ก่อนได้ |
| `Settings.onlineBooking.page.address` | Address of the page | ลิงก์ของหน้าจอง |
| `Settings.onlineBooking.page.copy` | Copy | คัดลอก |
| `Settings.onlineBooking.page.copied` | Copied. | คัดลอกแล้ว |
| `Settings.onlineBooking.page.copyFailed` | Couldn't copy. The address is selected: copy it yourself. | คัดลอกไม่ได้ เลือกลิงก์ไว้ให้แล้ว กรุณาคัดลอกเอง |
| `Orders.bookingPageFull` | The booking page is full: {count, plural, one {# unpaid booking} other {# unpaid bookings}} | หน้าจองเต็มแล้ว: {count, plural, other {มีการจองที่ยังไม่จ่าย # รายการ}} |
| `Settings.onlineBooking.page.payEnded` | Nobody can book on your page now: it asks for a payment, but card payments are not set up any more. Save "Nothing" to take bookings again. | ตอนนี้ลูกค้าจองผ่านหน้าจองไม่ได้ เพราะหน้านี้ให้จ่ายเงินตอนจอง แต่ร้านไม่มีการรับชำระด้วยบัตรแล้ว บันทึก "ไม่ต้องจ่าย" เพื่อเปิดรับจองอีกครั้ง |
| `Settings.onlineBooking.page.payNow` | When booking, the customer pays | ตอนจอง ลูกค้าจ่าย |
| `Settings.onlineBooking.page.payNothing` | Nothing | ไม่ต้องจ่าย |
| `Settings.onlineBooking.page.payNothingHelp` | The customer pays at pickup. | ลูกค้าจ่ายตอนรับรถ |
| `Settings.onlineBooking.page.payShare` | A percentage | เป็นเปอร์เซ็นต์ |
| `Settings.onlineBooking.page.payShareHelp` | Of everything on the order, without the deposit. The rest at pickup. | ของยอดทั้งหมดในออเดอร์ ไม่รวมเงินมัดจำ ส่วนที่เหลือจ่ายตอนรับรถ |
| `Settings.onlineBooking.page.payAll` | Everything | ทั้งหมด |
| `Settings.onlineBooking.page.payAllHelp` | Everything on the order, without the deposit. | ยอดทั้งหมดในออเดอร์ ไม่รวมเงินมัดจำ |
| `Settings.onlineBooking.page.payPercent` | Percent (1 to 99) | เปอร์เซ็นต์ (1 ถึง 99) |
| `Settings.onlineBooking.page.payNotSetUp` | Card payments are not set up. | ยังไม่ได้ตั้งค่าการรับชำระด้วยบัตร |
| `Settings.onlineBooking.when.title` | Time | เวลา |
| `Settings.onlineBooking.when.intro` | For online bookings only. Your team can always book. | ใช้กับการจองออนไลน์เท่านั้น ทีมงานจองได้เสมอ |
| `Settings.onlineBooking.when.timeBetween` | Time between online bookings (hours) | เวลาเว้นระหว่างการจองออนไลน์ (ชั่วโมง) |
| `Settings.onlineBooking.when.timeBetweenHelp` | Between one rental and the next on the same bike. 0 is none; up to 168. A model can have its own. | ระหว่างการเช่าหนึ่งกับครั้งถัดไปของรถคันเดียวกัน 0 คือไม่มี สูงสุด 168 รถแต่ละรุ่นตั้งเวลาของตัวเองได้ |
| `Settings.onlineBooking.when.notice` | Minimum notice (hours) | แจ้งล่วงหน้าอย่างน้อย (ชั่วโมง) |
| `Settings.onlineBooking.when.noticeAt` | Minimum notice, {name} (hours) | แจ้งล่วงหน้าอย่างน้อย {name} (ชั่วโมง) |
| `Settings.onlineBooking.when.noticeHelp` | How long before pickup a customer must book. 0 is none; up to 720. | ลูกค้าต้องจองก่อนรับรถนานแค่ไหน 0 คือไม่ต้องแจ้งล่วงหน้า สูงสุด 720 |
| `Settings.onlineBooking.cancel.title` | Canceling | การยกเลิก |
| `Settings.onlineBooking.cancel.text` | What your page says about canceling | ข้อความเรื่องการยกเลิกในหน้าจอง |
| `Settings.onlineBooking.cancel.help` | Customers can't cancel by themselves: they write to you, and you cancel the order. Leave it blank to say nothing. | ลูกค้ายกเลิกเองไม่ได้ ต้องติดต่อร้าน แล้วร้านยกเลิกออเดอร์ให้ เว้นว่างไว้ถ้าไม่ต้องการแสดงข้อความ |
| `Settings.bookingRules.intro` | How short a rental can be, how long a booking is held while someone pays, and same-day bookings on Moto Mangos. | เช่าสั้นที่สุดได้กี่วัน กันรถไว้นานแค่ไหนระหว่างที่ลูกค้าชำระเงิน และการจองวันเดียวกันบน Moto Mangos |
| `Settings.bookingRules.location.intro` | Blank is no rule. | เว้นว่างคือไม่มีกฎ |
| `FormErrors.onlineBookingNotOpen` | Booking pages aren't open here yet. | หน้าจองยังไม่เปิดให้ใช้ที่นี่ |
| `FormErrors.onlineBookingTextLong` | Keep it under 1,000 characters. | ใส่ได้ไม่เกิน 1,000 ตัวอักษร |
| `FormErrors.onlineBookingBothNeeded` | Fill in the time between and the notice first. 0 is allowed. | กรอกเวลาเว้นและการแจ้งล่วงหน้าก่อน ใส่ 0 ได้ |
| `FormErrors.onlineBookingPercent` | Type a whole number from 1 to 99. | ใส่จำนวนเต็มตั้งแต่ 1 ถึง 99 |
| `FormErrors.onlineBookingNoPayments` | Card payments are not set up. | ยังไม่ได้ตั้งค่าการรับชำระด้วยบัตร |
| `Book.title` | Book at {shop} | จองกับ {shop} |
| `Book.pickup` | Pickup | รับรถ |
| `Book.return` | Return | คืนรถ |
| `Book.time` | Time | เวลา |
| `Book.howMany` | How many bikes | จำนวนรถ |
| `Book.shopTime` | Times are the shop's local time. | เวลาตามเวลาท้องถิ่นของร้าน |
| `Book.looking` | Looking… | กำลังค้นหา… |
| `Book.longer` | Longer than {days} days, or more bikes? | เช่านานกว่า {days} วัน หรือต้องการรถเพิ่ม? |
| `Book.ask` | Ask on WhatsApp | สอบถามทาง WhatsApp |
| `Book.shorter` | Return by {time} and pay {days, plural, one {# day} other {# days}} instead of {now}. | คืนรถภายใน {time} จ่ายเพียง {days, plural, other {# วัน}} แทน {now} วัน |
| `Book.bikes` | Bikes | รถ |
| `Book.for` | {bikes, plural, one {} other {# bikes, }}{days, plural, one {# day} other {# days}} | {bikes, plural, =1 {} other {# คัน }}{days, plural, other {# วัน}} |
| `Book.fromDays` | Only for {days} days or longer | เช่าขั้นต่ำ {days} วัน |
| `Book.notFree` | Not free | ไม่ว่าง |
| `Book.noBikes` | No bikes for this time. Try another day. | ไม่มีรถในช่วงเวลานี้ ลองเลือกวันอื่น |
| `Book.nothing` | Online booking isn't possible right now. Please ask us. | ตอนนี้ยังจองออนไลน์ไม่ได้ กรุณาสอบถามทางร้าน |
| `Book.gone` | This bike isn't free for this time any more. Choose another one. | รถรุ่นนี้ไม่ว่างในช่วงเวลานี้แล้ว กรุณาเลือกรุ่นอื่น |
| `Book.back` | Other bikes and times | รถรุ่นอื่นและเวลาอื่น |
| `Book.included` | Included: {list} | รวมแล้ว: {list} |
| `Book.extras` | Extras | ของเสริม |
| `Book.eachBike` | With each bike. | ต่อรถแต่ละคัน |
| `Book.boxes.hotel` | Hotel name and address | ชื่อและที่อยู่โรงแรม |
| `Book.boxes.name` | Name | ชื่อ |
| `Book.boxes.phone` | Phone | เบอร์โทร |
| `Book.boxes.phoneHelp` | With your country code, for example +49 | ใส่รหัสประเทศด้วย เช่น +66 |
| `Book.boxes.email` | Email | อีเมล |
| `Book.errors.hotel` | Write the hotel's name and address. | กรอกชื่อและที่อยู่โรงแรม |
| `Book.errors.name` | Write your name. | กรอกชื่อของคุณ |
| `Book.errors.phone` | Start with + and your country code, for example +49 171 1234567. | เริ่มด้วย + และรหัสประเทศ เช่น +66 81 234 5678 |
| `Book.errors.email` | Check your email address. | ตรวจสอบอีเมลของคุณ |
| `Book.sums.total` | Total | รวมทั้งหมด |
| `Book.sums.deposit` | Refundable deposit | เงินมัดจำ (ได้คืน) |
| `Book.sums.bring` | Due at pickup | ยอดที่ต้องจ่ายตอนรับรถ |
| `Book.sums.now` | Paid now | จ่ายแล้วตอนนี้ |
| `Book.sums.rest` | Rental still to pay | ค่าเช่าที่ยังต้องจ่าย |
| `Book.sums.due` | Due at pickup | ยอดที่ต้องจ่ายตอนรับรถ |
| `Book.payNothing` | You pay nothing now. You pay at pickup. | ตอนนี้ยังไม่ต้องจ่าย จ่ายตอนรับรถ |
| `Book.book` | Book | จอง |
| `Book.booking` | Booking… | กำลังจอง… |
| `Book.others` | See other bikes and times | ดูรถรุ่นอื่นและเวลาอื่น |
| `Book.trouble.taken` | Just taken. Somebody was faster. | เพิ่งมีคนจองไปก่อน |
| `Book.trouble.dates` | This time can't be booked any more. | เวลานี้จองไม่ได้แล้ว |
| `Book.trouble.price` | The price is now {total}. Nothing is booked yet. Press Book to take it. | ราคาตอนนี้คือ {total} ยังไม่ได้จอง กดจองถ้าตกลงราคานี้ |
| `Book.trouble.try_again` | Nothing is booked yet. Please press Book again. | ยังไม่ได้จอง กรุณากดจองอีกครั้ง |
| `Book.trouble.no_answer` | We don't know yet whether your booking arrived. Press Book again: you won't book twice. | ยังไม่แน่ใจว่าการจองส่งถึงร้านหรือไม่ กดจองอีกครั้งได้ ระบบจะไม่จองซ้ำ |
| `Book.trouble.ask` | This can't be booked online. Please ask us. | รายการนี้จองออนไลน์ไม่ได้ กรุณาสอบถามทางร้าน |
| `Book.done.title` | Booked | จองแล้ว |
| `Book.done.code` | Your code is | รหัสการจองของคุณคือ |
| `Book.done.picture` | Take a picture of this. | ถ่ายภาพหน้าจอนี้เก็บไว้ |
| `Book.done.from` | Pickup: {when} | รับรถ: {when} |
| `Book.done.to` | Return: {when} | คืนรถ: {when} |
| `Book.done.map` | Map | แผนที่ |
| `Book.notFound.title` | Page not found | ไม่พบหน้านี้ |
| `Book.notFound.body` | There is no booking page here. | ไม่มีหน้าจองที่นี่ |
| `Book.broken` | Something went wrong. Please try again. | เกิดข้อผิดพลาด กรุณาลองอีกครั้ง |
| `Book.again` | Try again | ลองอีกครั้ง |

## Online booking, part 3: a photo for each model, and "Ask where to bring it" (25 Dec 2026)

Branch `platform/booking-photos`. The help article [Show a photo and ask where to deliver on your booking page](../help/th/products/booking-page-photo-and-delivery.md) is new in Thai too. `Fleet.model.photosLater` ("Photos are added with the online booking page.") is gone.

| Key | English | Thai |
| --- | --- | --- |
| `Fleet.model.photoAfterSave` | You can add a photo once the product is saved. | เพิ่มรูปได้หลังจากบันทึกสินค้าแล้ว |
| `Products.photo.title` | Photo | รูปภาพ |
| `Products.photo.intro` | Customers see it on your booking page, while the product can be booked online. One photo for each product. | ลูกค้าเห็นรูปนี้บนหน้าจองของร้าน ขณะที่สินค้านี้จองออนไลน์ได้ สินค้าละหนึ่งรูป |
| `Products.photo.none` | No photo yet. | ยังไม่มีรูป |
| `Products.photo.alt` | Photo of {name} | รูปของ {name} |
| `Products.photo.add` | Add a photo | เพิ่มรูป |
| `Products.photo.change` | Change the photo | เปลี่ยนรูป |
| `Products.photo.remove` | Take the photo away | นำรูปออก |
| `Products.photo.removeQuestion` | Take this photo away? Customers won't see it any more. | นำรูปนี้ออกหรือไม่ ลูกค้าจะไม่เห็นรูปนี้อีก |
| `Products.photo.busy` | Saving… | กำลังบันทึก… |
| `Products.photo.saved` | Photo saved. | บันทึกรูปแล้ว |
| `Products.photo.removed` | Photo taken away. | นำรูปออกแล้ว |
| `Products.photo.refused.not_a_photo` | That is not a photo. Choose a JPEG, PNG or WebP picture. | ไฟล์นี้ไม่ใช่รูป กรุณาเลือกรูป JPEG, PNG หรือ WebP |
| `Products.photo.refused.too_big` | This photo can't be made small enough. Try another one. | ย่อรูปนี้ให้เล็กพอไม่ได้ กรุณาลองรูปอื่น |
| `Products.photo.refused.cant_redraw` | This browser can't read that photo. Take it again as a JPEG, or use another browser. | เบราว์เซอร์นี้อ่านรูปนั้นไม่ได้ กรุณาถ่ายใหม่เป็น JPEG หรือใช้เบราว์เซอร์อื่น |
| `Products.photo.refused.not_allowed` | You can't do that. | คุณทำสิ่งนี้ไม่ได้ |
| `Products.photo.refused.failed` | Couldn't save the photo. Please try again. | บันทึกรูปไม่สำเร็จ กรุณาลองอีกครั้ง |
| `Products.general.asksWhereTo` | Ask where to bring it | ถามว่าให้ส่งที่ไหน |
| `Products.general.asksWhereToHelp` | For a delivery, for example. Your booking page then asks for the hotel, and charges this once for the whole booking, however many bikes. Until you tick it, the page asks for no hotel. | เช่น บริการส่งรถ หน้าจองของร้านจะถามชื่อโรงแรม และคิดเงินรายการนี้ครั้งเดียวต่อการจอง ไม่ว่าจะเช่ากี่คัน หากยังไม่เลือก หน้าจองจะไม่ถามชื่อโรงแรม |
| `Products.history.field.asks_where_to` | Ask where to bring it | ถามว่าให้ส่งที่ไหน |
| `Products.history.action.photo_add` | {who} added a photo to {what} | {who} เพิ่มรูปให้{what} |
| `Products.history.action.photo_change` | {who} changed the photo of {what} | {who} เปลี่ยนรูปของ{what} |
| `Products.history.action.photo_remove` | {who} took away the photo of {what} | {who} นำรูปของ{what}ออก |
| `FormErrors.whereOrCover` | Damage cover isn't brought anywhere. Tick only one of the two. | ความคุ้มครองความเสียหายไม่ต้องส่งไปที่ใด กรุณาเลือกเพียงอย่างเดียว |
| `Book.onceForAll` | Once for the whole booking. | คิดครั้งเดียวต่อการจอง |
| `Book.papers` | Please bring your passport and your driving licence. | กรุณานำหนังสือเดินทางและใบขับขี่มาด้วย |

## Online booking, part 5: the emails (25 Dec 2026)

The emails to the customer ("Booked", "Canceled") and to the shop ("New online booking"), and the line on a canceled order that sends the second one.

| Key | English | Thai |
| --- | --- | --- |
| `Emails.booking.code` | Your code | รหัสการจองของคุณ |
| `Emails.booking.pickup` | Pickup: {when} | รับรถ: {when} |
| `Emails.booking.return` | Return: {when} | คืนรถ: {when} |
| `Emails.booking.shopTime` | Times are the shop's local time. | เวลาตามเวลาท้องถิ่นของร้าน |
| `Emails.booking.extras` | Extras | ของเสริม |
| `Emails.booking.total` | Total: {amount} | รวมทั้งหมด: {amount} |
| `Emails.booking.deposit` | Refundable deposit: {amount} | เงินมัดจำ (ได้คืน): {amount} |
| `Emails.booking.totalAtPickup` | Total: {amount}, to pay at pickup | รวมทั้งหมด: {amount} ชำระตอนรับรถ |
| `Emails.booking.paid` | Paid now: {amount} | ชำระแล้วตอนนี้: {amount} |
| `Emails.booking.rental` | Rental still to pay: {amount} | ค่าเช่าที่ยังต้องชำระ: {amount} |
| `Emails.booking.due` | Due at pickup: {amount} | ยอดที่ต้องชำระตอนรับรถ: {amount} |
| `Emails.booking.documents` | Please bring your passport and your driving licence. | กรุณานำหนังสือเดินทางและใบขับขี่มาด้วย |
| `OrderPage.bookedMailFailed` | The booking email could not be sent. | ส่งอีเมลการจองถึงลูกค้าไม่ได้ |
| `Emails.booking.where` | Where | สถานที่ |
| `Emails.booking.map` | Map | แผนที่ |
| `Emails.booking.phone` | Phone | โทร |
| `Emails.booking.canceling` | Canceling | การยกเลิก |
| `Emails.booking.notYou` | You didn't book this? Then somebody typed your address by mistake, and you can ignore this email. | หากคุณไม่ได้จอง อาจมีคนกรอกอีเมลของคุณโดยไม่ได้ตั้งใจ ไม่ต้องสนใจอีเมลนี้ |
| `Emails.booking.reply` | Questions? Reply to this email. | มีคำถาม ตอบกลับอีเมลนี้ได้เลย |
| `Emails.booking.footer` | Sent on behalf of {shop}. | ส่งในนามของ {shop} |
| `Emails.booking.confirmed.subject` | Booked at {shop}: {code} | จองกับ {shop} แล้ว: {code} |
| `Emails.booking.confirmed.title` | Booked at {shop} | จองกับ {shop} แล้ว |
| `Emails.booking.canceled.subject` | Canceled: your booking at {shop}, {code} | ยกเลิกแล้ว: การจองของคุณกับ {shop}, {code} |
| `Emails.booking.canceled.title` | Your booking at {shop} is canceled | การจองของคุณกับ {shop} ถูกยกเลิกแล้ว |
| `Emails.booking.canceled.questions` | The shop has canceled this booking. If you didn't ask for that, please contact the shop. | ทางร้านยกเลิกการจองนี้แล้ว หากคุณไม่ได้ขอยกเลิก กรุณาติดต่อร้าน |
| `Emails.booking.new.subject` | New online booking: {bike}, {when} | มีการจองออนไลน์ใหม่: {bike}, {when} |
| `Emails.booking.new.title` | New online booking | มีการจองออนไลน์ใหม่ |
| `Emails.booking.new.code` | Code | รหัสการจอง |
| `Emails.booking.new.customer` | Customer | ลูกค้า |
| `Emails.booking.new.hotel` | Hotel | โรงแรม |
| `Emails.booking.new.order` | Order #{number} | ออเดอร์ #{number} |
| `OrderPage.canceled.mail.offer` | The customer hasn't been told by email. | ยังไม่ได้แจ้งลูกค้าทางอีเมล |
| `OrderPage.canceled.mail.no_email` | The customer has no email address. Tell them another way. | ลูกค้าไม่มีอีเมล กรุณาแจ้งลูกค้าทางอื่น |
| `OrderPage.canceled.mail.waiting` | The email to the customer is waiting to be sent. | อีเมลถึงลูกค้ากำลังรอส่ง |
| `OrderPage.canceled.mail.sent` | Email sent to the customer, {time}. | ส่งอีเมลถึงลูกค้าแล้ว {time} |
| `OrderPage.canceled.mail.not_sent` | The email to the customer wasn't sent. | อีเมลถึงลูกค้ายังไม่ได้ส่ง |
| `OrderPage.canceled.mail.unclear` | We don't know if the email reached the customer. They may get it twice if you send it again. | ไม่แน่ใจว่าอีเมลถึงลูกค้าหรือไม่ ถ้าส่งอีกครั้ง ลูกค้าอาจได้รับซ้ำ |
| `OrderPage.canceled.mail.send` | Send email | ส่งอีเมล |
| `OrderPage.canceled.mail.again` | Send again | ส่งอีกครั้ง |
| `OrderActions.refusal.nothing_to_send` | There is no email to send for this order now. | ตอนนี้ไม่มีอีเมลที่ต้องส่งสำหรับออเดอร์นี้ |
| `OrderActions.refusal.no_email` | The customer has no email address. Tell them another way. | ลูกค้าไม่มีอีเมล กรุณาแจ้งลูกค้าทางอื่น |
| `OrderActions.refusal.may_have_been_sent` | The last email may have arrived. Look at the order again before you send another. | อีเมลครั้งก่อนอาจส่งถึงแล้ว กรุณาดูออเดอร์อีกครั้งก่อนส่งซ้ำ |

## The payment window (25 Dec 2026)

New or changed Thai in `apps/platform/messages/th.json`, a draft for Korn. The window opens with "Take payment" (รับชำระเงิน) on an order, and takes the rental and the deposit in one press. The last three are in the Pick up window.

| Key | English | Thai |
| --- | --- | --- |
| `OrderPage.depositRule.take` | Take deposit | รับเงินมัดจำ |
| `OrderPage.depositRule.takeMore` | Take {amount} more | รับเพิ่ม {amount} |
| `OrderActions.refusal.figures_changed` | Somebody else changed this order. Nothing was saved. Look at the new figures. | มีคนอื่นแก้ไขออเดอร์นี้ ยังไม่มีการบันทึก โปรดดูยอดใหม่ |
| `OrderActions.take.order` | Order #{number} | ออเดอร์ #{number} |
| `OrderActions.take.reading` | Reading the order… | กำลังอ่านออเดอร์… |
| `OrderActions.take.rental` | Rental | ค่าเช่า |
| `OrderActions.take.deposit` | Deposit | เงินมัดจำ |
| `OrderActions.take.rentalPaid` | Rental paid | ชำระค่าเช่าแล้ว |
| `OrderActions.take.rentalLater` | Rental {amount} due later | ค่าเช่า {amount} ชำระภายหลัง |
| `OrderActions.take.depositTaken` | Deposit {amount} taken | รับเงินมัดจำแล้ว {amount} |
| `OrderActions.take.depositHeld` | Deposit {amount} held on card | กันวงเงินบัตรเป็นมัดจำแล้ว {amount} |
| `OrderActions.take.atMost` | At most {amount} | ไม่เกิน {amount} |
| `OrderActions.take.moreThanAsked` | {amount} more than asked. | มากกว่าที่เรียกเก็บ {amount} |
| `OrderActions.take.noCard` | The deposit can't go on the terminal. Empty it to pay the rental by card. | เงินมัดจำรับผ่านเครื่องรูดบัตรไม่ได้ ลบยอดมัดจำออกก่อนเพื่อชำระค่าเช่าด้วยบัตร |
| `OrderActions.take.credit` | {amount} paid too much is on this order. It does not pay the deposit. | ออเดอร์นี้มีเงินที่ชำระเกิน {amount} ซึ่งไม่นับเป็นเงินมัดจำ |
| `OrderActions.take.addNote` | Add a note | เพิ่มหมายเหตุ |
| `OrderActions.take.note` | Note | หมายเหตุ |
| `OrderActions.take.none` | Take | รับเงิน |
| `OrderActions.take.sum` | Take {amount} | รับเงิน {amount} |
| `OrderActions.take.sumDeposit` | Take {amount} deposit | รับเงินมัดจำ {amount} |
| `OrderActions.pickUp.toPay` | To pay {amount} | ต้องชำระ {amount} |
| `OrderActions.pickUp.takePayment` | Take payment | รับชำระเงิน |
| `OrderActions.pickUp.confirmUnpaid` | Pick up, {amount} not paid | ยืนยันรับรถ ยังไม่ชำระ {amount} |

Gone with the old windows: `OrderPage.deposit.take`, `OrderPage.deposit.takeTopUp`, `OrderActions.money.depositTitle`, `OrderActions.money.record`, `OrderActions.money.dueNow`, `OrderActions.pickUp.takeDeposit`, `OrderActions.pickUp.depositApart`, `OrderActions.pickUp.noDeposit`, `OrderActions.pickUp.depositNotRecorded`.

Help, `docs/help/th/orders/`: `take-a-payment.md` (mostly new), and parts of `pick-up-a-rental.md`, `security-deposit.md` and `swap-a-vehicle.md`.

## The deposit as a hold on a card (card hold, part A)

| Key | English | Thai |
| --- | --- | --- |
| `PayBack.title` | Card page | หน้าบัตร |
| `PayBack.held.title` | Your card is ready | บัตรของคุณเรียบร้อยแล้ว |
| `PayBack.held.body` | The deposit is held on your card, not charged. You can close this page. | กันวงเงินมัดจำบนบัตรของคุณแล้ว ยังไม่ได้ตัดเงิน คุณปิดหน้านี้ได้เลย |
| `PayBack.stopped.title` | Not finished | ยังไม่เสร็จ |
| `PayBack.stopped.body` | You left the card page before it was finished. Nothing was charged. The shop can show you the code again. | คุณออกจากหน้าบัตรก่อนทำรายการเสร็จ ยังไม่มีการตัดเงิน ทางร้านแสดงโค้ดให้คุณใหม่ได้ |
| `CardHold.title` | Hold the deposit on a card | กันวงเงินมัดจำบนบัตร |
| `CardHold.ask` | Hold {amount} on the customer's card | กันวงเงิน {amount} บนบัตรของลูกค้า |
| `CardHold.opening` | Opening the card page… | กำลังเปิดหน้าบัตร… |
| `CardHold.qr` | QR code of the card page | คิวอาร์โค้ดของหน้าบัตร |
| `CardHold.scan` | The customer scans this code with their phone. | ให้ลูกค้าสแกนโค้ดนี้ด้วยโทรศัพท์ |
| `CardHold.notCharged` | Held, not charged. Open until {time}. | กันวงเงินไว้ ไม่ได้ตัดเงิน เปิดถึง {time} |
| `CardHold.waiting` | Waiting for the customer | รอลูกค้า |
| `CardHold.checking` | Still checking. Please wait. | กำลังตรวจสอบ กรุณารอสักครู่ |
| `CardHold.tablet` | Open on this tablet | เปิดบนแท็บเล็ตนี้ |
| `CardHold.check` | Check now | ตรวจสอบตอนนี้ |
| `CardHold.checkWorking` | Checking… | กำลังตรวจสอบ… |
| `CardHold.cash` | Take cash instead | รับเงินสดแทน |
| `CardHold.cashWorking` | Closing the card page… | กำลังปิดหน้าบัตร… |
| `CardHold.held` | Held {amount} until {time}. | กันวงเงิน {amount} แล้ว ถึง {time} |
| `CardHold.heldNoEnd` | Held {amount}. | กันวงเงิน {amount} แล้ว |
| `CardHold.done` | Done | เสร็จสิ้น |
| `CardHold.closed` | The page closed. Nothing is held. | หน้าบัตรปิดแล้ว ไม่มีการกันวงเงิน |
| `CardHold.again` | Ask again | ขอใหม่อีกครั้ง |
| `CardHold.refused.not_allowed` | You can't hold a deposit on a card for this order. | คุณไม่มีสิทธิ์กันวงเงินมัดจำบนบัตรสำหรับออเดอร์นี้ |
| `CardHold.refused.nothing_to_pay` | No deposit is to be paid on this order. | ออเดอร์นี้ไม่มีมัดจำที่ต้องชำระ |
| `CardHold.refused.order_closed` | This order is closed. | ออเดอร์นี้ปิดแล้ว |
| `CardHold.refused.no_account` | This shop has no account for card payments yet. | ร้านนี้ยังไม่มีบัญชีสำหรับรับชำระด้วยบัตร |
| `CardHold.refused.being_paid` | The customer's bank is at it. Wait a moment and check again. | ธนาคารของลูกค้ากำลังดำเนินการ รอสักครู่แล้วตรวจสอบอีกครั้ง |
| `CardHold.refused.no_answer` | We don't know yet. Try again: a second card page can't be opened this way. | ยังไม่ทราบผล ลองอีกครั้งได้ จะไม่มีการเปิดหน้าบัตรซ้ำเป็นหน้าที่สอง |
| `CardHold.refused.try_again` | Someone else was working on this order. Try again. | มีคนอื่นกำลังทำออเดอร์นี้อยู่ ลองอีกครั้ง |
| `CardHold.refused.failed` | This didn't work. Mango Works has been told. Please take the deposit another way. | ทำรายการไม่สำเร็จ ระบบแจ้ง Mango Works แล้ว กรุณารับมัดจำด้วยวิธีอื่น |
| `CardHold.keep.title` | Keep from the card hold | หักจากวงเงินที่กันไว้บนบัตร |
| `CardHold.keep.amount` | Keep | หัก |
| `CardHold.keep.once` | {amount} is let go. This can be done once. | จะปล่อยวงเงิน {amount} ทำได้เพียงครั้งเดียว |
| `CardHold.keep.onceAll` | Nothing is let go. This can be done once. | ไม่มีวงเงินที่จะปล่อย ทำได้เพียงครั้งเดียว |
| `CardHold.keep.atMost` | At most {amount} | สูงสุด {amount} |
| `CardHold.keep.confirm` | Keep {keep}, let go {rest} | หัก {keep} ปล่อย {rest} |
| `CardHold.keep.confirmAll` | Keep {keep} | หัก {keep} |
| `CardHold.keep.working` | Working… | กำลังทำรายการ… |
| `CardHold.keep.nothingOpen` | Nothing is open on this order. Add the charge first. | ออเดอร์นี้ไม่มียอดค้างชำระ กรุณาเพิ่มค่าใช้จ่ายก่อน |
| `CardHold.keep.kept` | {amount} kept. | หัก {amount} แล้ว |
| `CardHold.keep.keptAndRest` | {amount} kept, {rest} let go. | หัก {amount} แล้ว ปล่อยวงเงิน {rest} แล้ว |
| `CardHold.keep.unknown` | We don't know yet whether {amount} was taken. | ยังไม่ทราบว่าหัก {amount} ไปแล้วหรือไม่ |
| `CardHold.keep.again` | Send again: {amount} | ส่งอีกครั้ง: {amount} |
| `CardHold.keep.againHint` | Sending again takes nothing twice. Another amount can be sent after 5 minutes, once Check now says that nothing was taken. | ส่งอีกครั้งจะไม่หักเงินซ้ำ ส่งยอดอื่นได้หลังจาก 5 นาที เมื่อกดตรวจสอบตอนนี้แล้วพบว่ายังไม่มีการหักเงิน |
| `CardHold.keep.stillHeld` | The whole hold still stands. Nothing was taken so far. | วงเงินทั้งหมดยังกันอยู่ จนถึงตอนนี้ยังไม่มีการหักเงิน |
| `CardHold.letGo.title` | Let the card hold go | ปล่อยวงเงินที่กันไว้บนบัตร |
| `CardHold.letGo.question` | Let {amount} go? | ปล่อยวงเงิน {amount} หรือไม่ |
| `CardHold.letGo.warning` | This can't be undone. The customer's bank may take some days to show it. | ทำแล้วย้อนกลับไม่ได้ ธนาคารของลูกค้าอาจใช้เวลาหลายวันกว่าจะแสดงผล |
| `CardHold.letGo.confirm` | Let go | ปล่อยวงเงิน |
| `CardHold.letGo.working` | Working… | กำลังทำรายการ… |
| `CardHold.letGo.done` | {amount} let go. | ปล่อยวงเงิน {amount} แล้ว |
| `CardHold.letGo.unknown` | We don't know yet whether {amount} was let go. | ยังไม่ทราบว่าปล่อยวงเงิน {amount} ไปแล้วหรือไม่ |
| `CardHold.letGo.again` | Send again | ส่งอีกครั้ง |
| `CardHold.letGo.againHint` | Sending it again is safe. | ส่งอีกครั้งได้อย่างปลอดภัย |
| `CardHold.letGo.stillHeld` | The hold still stands. | วงเงินยังกันอยู่ |
| `CardHold.problem.hold_ended` | This hold has ended. Nothing was taken. | การกันวงเงินนี้สิ้นสุดแล้ว ไม่มีการหักเงิน |
| `CardHold.problem.already_taken` | Money was already taken from this hold. The page shows how much. | มีการหักเงินจากวงเงินนี้ไปแล้ว ดูยอดได้ในหน้านี้ |
| `CardHold.problem.already_let_go` | This hold was already let go. Nothing was taken. | ปล่อยวงเงินนี้ไปแล้ว ไม่มีการหักเงิน |
| `CardHold.problem.nothing_held` | Nothing is held on the card. | ไม่มีวงเงินที่กันไว้บนบัตร |
| `CardHold.problem.step_open_keep` | Keep {amount} was asked for and isn't answered yet. Try again 5 minutes after it was sent. | มีการขอหัก {amount} ไว้และยังไม่ทราบผล กรุณาลองอีกครั้งหลังจากส่งไปแล้ว 5 นาที |
| `CardHold.problem.step_open_let_go` | Let go was asked for and isn't answered yet. Try again 5 minutes after it was sent. | มีการขอปล่อยวงเงินไว้และยังไม่ทราบผล กรุณาลองอีกครั้งหลังจากส่งไปแล้ว 5 นาที |
| `CardHold.problem.order_changed` | The order changed meanwhile: {open} is open and {held} is held. Nothing was sent. Look again. | ออเดอร์มีการเปลี่ยนแปลง: ค้างชำระ {open} และกันวงเงินไว้ {held} ยังไม่ได้ส่งรายการ กรุณาตรวจดูอีกครั้ง |
| `CardHold.problem.overpayment` | Only {open} is open on this order. Nothing was sent. | ออเดอร์นี้ค้างชำระเพียง {open} ยังไม่ได้ส่งรายการ |
| `CardHold.problem.deposit_exceeded` | Only {left} is held. Nothing was sent. | กันวงเงินไว้เพียง {left} ยังไม่ได้ส่งรายการ |
| `CardHold.problem.not_in_books` | This hold isn't entered on the order, so nothing can be kept from it. Mango Works must look at it. | การกันวงเงินนี้ยังไม่ได้บันทึกในออเดอร์ จึงหักเงินไม่ได้ Mango Works ต้องตรวจสอบ |
| `CardHold.problem.not_allowed` | You can't do this. Ask an owner or manager. | คุณไม่มีสิทธิ์ทำรายการนี้ กรุณาแจ้งเจ้าของร้านหรือผู้จัดการ |
| `CardHold.problem.dispute_open` | The customer's bank disputes this. Nothing was sent. | ธนาคารของลูกค้าปฏิเสธรายการนี้ ยังไม่ได้ส่งรายการ |
| `CardHold.problem.try_again` | Someone else was working on this order. Nothing was sent. Try again. | มีคนอื่นกำลังทำออเดอร์นี้อยู่ ยังไม่ได้ส่งรายการ ลองอีกครั้ง |
| `CardHold.problem.failed` | This didn't work. Nothing was taken. Mango Works has been told. | ทำรายการไม่สำเร็จ ไม่มีการหักเงิน ระบบแจ้ง Mango Works แล้ว |
| `CardHold.keep.takenNotInBooks` | {amount} taken, but not in the books yet: tell the manager. | หัก {amount} แล้ว แต่ยังไม่ได้บันทึกในบัญชี กรุณาแจ้งผู้จัดการ |
| `CardHold.problem.page_open` | Close the payment page first. | กรุณาปิดหน้าชำระเงินก่อน |
| `CardHold.problem.given_up` | It wasn't done: the whole hold still stands. You can ask again. | รายการนั้นไม่สำเร็จ วงเงินทั้งหมดยังกันอยู่ ส่งใหม่ได้ |
| `CardHold.problem.link_page_open` | The customer has a payment page open. Withdraw the payment link first. | ลูกค้ากำลังเปิดหน้าชำระเงินอยู่ กรุณายกเลิกลิงก์ชำระเงินก่อน |
| `CardHold.withdrawLink` | Withdraw the payment link | ยกเลิกลิงก์ชำระเงิน |
| `CardHold.keep.linkWithdrawn` | The payment link is withdrawn. Now you can keep the money. | ยกเลิกลิงก์ชำระเงินแล้ว ตอนนี้คุณเก็บเงินได้ |
| `CardHold.keep.linkNotWithdrawn` | The payment link couldn't be withdrawn. Try again. | ยกเลิกลิงก์ชำระเงินไม่สำเร็จ กรุณาลองใหม่ |
| `OnlinePayments.stillHeld` | {amount} still held on a card | ยังกันวงเงิน {amount} ไว้บนบัตร |
| `OnlinePayments.letGo` | Let go | ปล่อยวงเงิน |

| `Book.pay.button` | Pay {amount} and book | จ่าย {amount} และจอง |
| `Book.pay.next` | You pay on the next page. The bike is held for you while you pay. | จ่ายเงินในหน้าถัดไป ระหว่างจ่ายเงินเรากันรถไว้ให้คุณ |
| `Book.pay.opening` | Opening the payment page… | กำลังเปิดหน้าจ่ายเงิน… |
| `Book.pay.price` | The price is now {total}, and you pay {now} of it now. Nothing is booked yet. Press the button to take it. | ราคาตอนนี้คือ {total} โดยจ่ายตอนนี้ {now} ยังไม่ได้จอง กดปุ่มถ้าตกลงราคานี้ |
| `Book.pay.try_again` | Nothing is booked yet. Please press the button again. | ยังไม่ได้จอง กรุณากดปุ่มอีกครั้ง |
| `Book.pay.no_answer` | We don't know yet whether your booking arrived. Press the button again: you won't book twice. | ยังไม่แน่ใจว่าการจองส่งถึงร้านหรือไม่ กดปุ่มอีกครั้งได้ ระบบจะไม่จองซ้ำ |
| `Book.pay.no_page` | We couldn't open the payment page. Try again. | เปิดหน้าจ่ายเงินไม่ได้ กรุณาลองอีกครั้ง |
| `Book.pay.not_paid` | Nothing was paid, and nothing is booked. | ยังไม่มีการจ่ายเงิน และยังไม่ได้จอง |
| `Book.pay.waiting` | Nothing was paid yet | ยังไม่มีการจ่ายเงิน |
| `Book.pay.goPay` | Go to payment | ไปหน้าจ่ายเงิน |
| `Book.pay.startAgain` | Start again | เริ่มใหม่ |
| `Book.pay.checking` | We are checking your payment. | เรากำลังตรวจสอบการจ่ายเงินของคุณ |
| `Book.pay.dontPay` | Please don't pay again. | กรุณาอย่าจ่ายซ้ำ |
| `Book.pay.slow` | This takes longer than usual. We will email you. Your code is {code}. | ใช้เวลานานกว่าปกติ เราจะส่งอีเมลถึงคุณ รหัสการจองของคุณคือ {code} |
| `Book.pay.tooLateTitle` | Paid too late | จ่ายเงินช้าเกินไป |
| `Book.pay.tooLate` | Your payment of {amount} came too late, and the bike is no longer held. The shop gives the money back. Write to us on WhatsApp. | เราได้รับเงิน {amount} ของคุณช้าเกินไป และไม่ได้กันรถไว้ให้แล้ว ทางร้านจะคืนเงินให้ กรุณาติดต่อเราทาง WhatsApp |
| `Book.pay.changedTitle` | Booking changed | การจองมีการเปลี่ยนแปลง |
| `Book.pay.changed` | The shop has changed this booking. If you have a question, write to us on WhatsApp. | ทางร้านเปลี่ยนแปลงการจองนี้แล้ว หากมีคำถาม กรุณาติดต่อเราทาง WhatsApp |
| `Book.pay.canceledTitle` | Canceled | ยกเลิกแล้ว |
| `Book.pay.canceled` | This booking was canceled. If you have a question, write to us on WhatsApp. | การจองนี้ถูกยกเลิกแล้ว หากมีคำถาม กรุณาติดต่อเราทาง WhatsApp |

**A typed price ends with its own vehicle on a swap to another model (one-order-page plan, 14.9; 25 Dec 2026).** One line in the swap window, made of two sentences; the prices read as on New order ("฿220 ต่อวัน"). With "ไม่คิดเพิ่ม" or "ระบุจำนวนเอง" only the first sentence stands (26 Dec 2026); the help says so in one more sentence, and `orders/change-a-price.md` has "แม้จะพิมพ์ราคาปกติ" ("also when you type the list price").

| Key | English | Thai |
| --- | --- | --- |
| `OrderChanges.swap.typedPrice.notCarried` | The price typed for the {name}, {price}, is not carried. | ราคาที่ร้านกำหนดเองสำหรับ {name} ({price}) จะไม่ใช้กับรถคันใหม่ |
| `OrderChanges.swap.typedPrice.notCarriedPlain` | The price typed for the {name} is not carried. | ราคาที่ร้านกำหนดเองสำหรับ {name} จะไม่ใช้กับรถคันใหม่ |
| `OrderChanges.swap.typedPrice.newPrice` | {name}: list price {price}. | {name}: ราคาปกติ {price} |
| `OrderChanges.swap.typedPrice.newPricePlain` | The {name} takes its list price. | {name} คิดตามราคาปกติ |

Help, `docs/help/th/`: one paragraph in `orders/swap-a-vehicle.md` (a typed price and another model).

**The pencil on a saved order (one-order-page plan, 14.4; 26 Dec 2026).** The price of a line of a reserved or running order, on the spot; under the field one sentence says what it does to the money. The words for the price itself are New order's.

| Key | English | Thai |
| --- | --- | --- |
| `OrderPage.linePrice.scopeLabel` | Which months | เดือนที่ใช้ราคานี้ |
| `OrderPage.linePrice.scope.from` | From now on | ตั้งแต่นี้ไป |
| `OrderPage.linePrice.scope.month` | This month | เฉพาะเดือนนี้ |
| `OrderPage.linePrice.says.toPay` | {amount} more to pay | ต้องชำระเพิ่ม {amount} |
| `OrderPage.linePrice.says.tooMuch` | {amount} too much paid | ชำระเกินมา {amount} |
| `OrderPage.linePrice.says.lessToPay` | {amount} less to pay | ยอดที่ต้องชำระลดลง {amount} |
| `OrderPage.linePrice.says.covered` | {amount} more, already paid | เพิ่มขึ้น {amount} ชำระไว้แล้ว |
| `OrderPage.linePrice.says.moreThen` | {amount} more: {balance} to pay | เพิ่มขึ้น {amount}: ต้องชำระ {balance} |
| `OrderPage.linePrice.says.lessThen` | {amount} less: {balance} too much paid | ลดลง {amount}: ชำระเกินมา {balance} |
| `OrderPage.linePrice.working` | Working it out… | กำลังคำนวณ… |
| `OrderPage.linePrice.save` | Save price | บันทึกราคา |
| `OrderPage.linePrice.cancel` | Cancel | ยกเลิก |
| `OrderPage.linePrice.refusal.price_over_limit` | That is more than eleven times the price. Check the number. | ราคานี้มากกว่าสิบเอ็ดเท่าของราคาตอนนี้ โปรดตรวจสอบตัวเลข |
| `OrderPage.linePrice.refusal.nothing_changed` | That is the price it has. | ราคานี้เป็นราคาปัจจุบันอยู่แล้ว |
| `OrderPage.linePrice.refusal.price_change_not_allowed` | Changing the price needs the permission to change prices. Ask a manager. | การเปลี่ยนราคาต้องมีสิทธิ์เปลี่ยนราคา กรุณาติดต่อผู้จัดการ |
| `OrderPage.linePrice.refusal.charges_changed` | This order just changed. Check the line and type the price again. | คำสั่งซื้อนี้เพิ่งมีการเปลี่ยนแปลง กรุณาตรวจสอบรายการแล้วพิมพ์ราคาอีกครั้ง |
| `OrderPage.linePrice.refusal.total_changed` | The figures just changed. Check the new ones, then save. | ยอดเงินเพิ่งเปลี่ยน กรุณาตรวจสอบยอดใหม่แล้วบันทึก |
| `OrderPage.linePrice.refusal.not_editable` | This order can’t be changed any more. | แก้ไขคำสั่งซื้อนี้ไม่ได้แล้ว |
| `OrderPage.linePrice.refusal.rental_not_open` | This is back or canceled: its price can’t be changed any more. | รายการนี้คืนหรือยกเลิกแล้ว จึงเปลี่ยนราคาไม่ได้ |
| `OrderPage.linePrice.refusal.no_answer` | No answer came back. Check the price on the line before you try again. | ไม่ได้รับคำตอบกลับ กรุณาตรวจสอบราคาในรายการก่อนลองอีกครั้ง |
| `OrderPage.linePrice.refusal.try_again` | Somebody else is working on this order. Try again. | มีคนอื่นกำลังแก้ไขคำสั่งซื้อนี้ กรุณาลองอีกครั้ง |
| `OrderPage.linePrice.refusal.other` | The price was not saved. Reload the page and try again. | ยังไม่ได้บันทึกราคา กรุณาโหลดหน้านี้ใหม่แล้วลองอีกครั้ง |
| `OrderActions.history.linePrice` | Price of {name}: {price} | ราคาของ {name}: {price} |
| `OrderActions.history.underList` | {percent} under the list | ต่ำกว่าราคาปกติ {percent} |
| `OrderActions.history.overList` | {percent} over | สูงกว่าราคาปกติ {percent} |
| `OrderActions.history.thisMonthOnly` | for this month only | เฉพาะเดือนนี้ |
| `OrderActions.history.linePriceBack` | Price of {name} set back to the list price | เปลี่ยนราคาของ {name} กลับเป็นราคาปกติ |
| `OrderActions.history.event.change_line_price` | Price changed | เปลี่ยนราคา |

**A typed price may be higher than the list (one-order-page plan, 14.5; 25 Dec 2026).** `NewOrderForm.price.higher` is gone: a higher price is taken now.

| Key | English | Thai |
| --- | --- | --- |
| `NewOrderForm.price.tooMuch` | That is more than eleven times the price. At most {price}. | ราคานี้มากกว่าสิบเอ็ดเท่าของราคาตอนนี้ ใส่ได้ไม่เกิน {price} |
| `OrderActions.refusal.price_over_limit` | That is more than eleven times the price. Check the number. | ราคานี้มากกว่าสิบเอ็ดเท่าของราคาตอนนี้ โปรดตรวจสอบตัวเลข |
| `OrderChanges.special.introOver` | This rental has a price above the list ({amount} for {days} days, {percent} over). | รายการเช่านี้มีราคาสูงกว่าราคาปกติ ({amount} สำหรับ {days} วัน สูงกว่า {percent}) |
| `OrderChanges.special.keepOver` | Keep this price (the same % over) for the days used | คงราคานี้ (สูงกว่าราคาปกติเท่าเดิม) สำหรับวันที่ใช้จริง |
| `OrderChanges.special.keepOverNote` | The days used keep the same percentage over the list. | วันที่ใช้จริงคิดสูงกว่าราคาปกติในสัดส่วนเท่าเดิม |
| `OrderChanges.special.recalculateOverNote` | The days used are charged at the standard price, which is lower. | วันที่ใช้จริงคิดตามราคาปกติ ซึ่งต่ำกว่า |
| `OrderActions.history.priceChangeKeptOver` | Price change kept ({percent} over the list) | คงการเปลี่ยนราคาไว้ (สูงกว่าราคาปกติ {percent}) |

Help, `docs/help/th/`: a sentence or a paragraph in `orders/create-an-order.md`, `orders/return-early.md`, `orders/change-rental-dates.md` and `orders/extend-a-rental.md`.

## Restore and early pickup (26 Dec 2026)

New or changed Thai in `apps/platform/messages/th.json`, a draft for Korn. `before_pickup_time` had other words before.

| Key | English | Thai |
| --- | --- | --- |
| `OrderPage.main.restoreOnline` | Restore | กู้คืน |
| `OrderActions.refusal.unavailable_restore` | {name} isn't free for these dates any more. Nothing was changed. | {name} ไม่ว่างในช่วงวันที่นี้แล้ว ไม่มีอะไรเปลี่ยนแปลง |
| `OrderActions.refusal.before_pickup_time` | This rental hasn't started yet. Press Pick up again, or change the dates first. | การเช่านี้ยังไม่เริ่ม กดรับรถอีกครั้ง หรือเปลี่ยนวันที่ก่อน |
| `OrderActions.refusal.busy_before_start` | The bike has another booking or a repair before this rental starts. Choose another bike first. | รถคันนี้มีการจองอื่นหรือการซ่อมก่อนเวลาเริ่มเช่า โปรดเลือกรถคันอื่นก่อน |
| `OrderActions.refusal.never_confirmed` | This booking was never paid or confirmed, so it can't be restored. Make a new order. | การจองนี้ยังไม่เคยชำระเงินหรือยืนยัน จึงกู้คืนไม่ได้ โปรดสร้างคำสั่งซื้อใหม่ |
| `OrderActions.pickUp.early` | The rental starts at {time}. Pick up now? | การเช่าเริ่มเวลา {time} ส่งมอบรถตอนนี้เลยไหม |
| `OrderActions.pickUp.changeDates` | Change dates | เปลี่ยนวันที่ |
| `OrderActions.step.restore_online.title` | Restore booking | กู้คืนการจอง |
| `OrderActions.step.restore_online.intro` | The bikes are reserved again, at the same price. The customer gets no email. | รถจะถูกจองอีกครั้งในราคาเดิม ลูกค้าจะไม่ได้รับอีเมล |
| `OrderActions.step.restore_online.confirm` | Restore | กู้คืน |
| `OrderActions.history.restoredBooked` | Restored and reserved | กู้คืนและจองแล้ว |
| `OrderActions.step.restore.kept` | The {amount} you kept counts as paid again. | เงิน {amount} ที่ร้านเก็บไว้จะนับเป็นเงินที่ชำระแล้วอีกครั้ง |
| `OrderPage.payments.keptBack`, `OrderActions.history.keptBack` | Kept money counts again | เงินที่เก็บไว้นับเป็นชำระแล้วอีกครั้ง |

Help, `docs/help/th/orders/`: parts of `undo-archive-and-restore.md` and `pick-up-a-rental.md`, and a sentence in `cancel-a-rental-or-order.md`.

## The rental agreement by link (26 Dec 2026)

The customer's own phone (`AgreementLink`, `AgreementPage.link`) and the order (`Agreements`).

| Key | English | Thai |
| --- | --- | --- |
| `AgreementLink.title` | Rental agreement | สัญญาเช่า |
| `AgreementLink.open` | Open your agreement | เปิดสัญญาของคุณ |
| `AgreementLink.opening` | Opening… | กำลังเปิด… |
| `AgreementLink.signed` | Signed. Thank you | เซ็นแล้ว ขอบคุณ |
| `AgreementLink.over` | This page is over | หน้านี้ใช้ไม่ได้แล้ว |
| `AgreementLink.askShop` | Ask the shop for a new link. | กรุณาขอลิงก์ใหม่จากร้าน |
| `AgreementLink.tryLater` | Too many tries. Please try again in an hour. | ลองหลายครั้งเกินไป กรุณาลองใหม่ในอีกหนึ่งชั่วโมง |
| `AgreementLink.unread` | The agreement couldn't be opened. | เปิดสัญญาไม่ได้ |
| `AgreementLink.failed` | The link couldn't be opened. Please try again. | เปิดลิงก์ไม่ได้ กรุณาลองอีกครั้ง |
| `AgreementLink.tryAgain` | Try again | ลองอีกครั้ง |
| `AgreementLink.cut` | This link isn't complete. Open it again from the shop's message. | ลิงก์นี้ไม่ครบ กรุณาเปิดอีกครั้งจากข้อความของร้าน |
| `AgreementLink.openAgain` | Open the link again from the shop's message. | กรุณาเปิดลิงก์อีกครั้งจากข้อความของร้าน |
| `AgreementLink.turnOnJavaScript` | Turn on JavaScript to open your agreement. | กรุณาเปิดใช้ JavaScript เพื่อเปิดสัญญาของคุณ |
| `AgreementPage.link.notRight` | Not right? Tell the shop before you sign. | ไม่ถูกต้องใช่ไหม กรุณาแจ้งร้านก่อนเซ็น |
| `AgreementPage.link.said.signedOut` | Open the link again from the shop's message. | กรุณาเปิดลิงก์อีกครั้งจากข้อความของร้าน |
| `AgreementPage.link.said.signInHint` | Then come back to this page. Everything typed is still here. | แล้วกลับมาที่หน้านี้ ทุกอย่างที่กรอกไว้ยังอยู่ |
| `AgreementPage.link.said.notAllowed` | Nothing was signed. Please tell the shop. | ยังไม่ได้เซ็น กรุณาแจ้งร้าน |
| `AgreementPage.link.said.wrongAddress` | Nothing was signed. Open the link again from the shop's message. | ยังไม่ได้เซ็น กรุณาเปิดลิงก์อีกครั้งจากข้อความของร้าน |
| `AgreementPage.link.said.bad` | Nothing was signed. Please tell the shop. | ยังไม่ได้เซ็น กรุณาแจ้งร้าน |
| `AgreementPage.link.said.unknownStaff` | Please ask the shop. | กรุณาสอบถามร้าน |
| `AgreementPage.link.signed` | Signed. Thank you | เซ็นแล้ว ขอบคุณ |
| `AgreementPage.link.changed` | The shop changed this booking. | ร้านได้เปลี่ยนการจองนี้ |
| `AgreementPage.link.nothing` | Nothing was signed. | ยังไม่ได้เซ็น |
| `AgreementPage.link.readAgain` | Read it again | อ่านอีกครั้ง |
| `AgreementPage.link.keyUsed` | Something was signed already. | มีการเซ็นไปแล้ว |
| `AgreementPage.link.over` | This page is over | หน้านี้ใช้ไม่ได้แล้ว |
| `AgreementPage.link.askShop` | Please ask the shop. | กรุณาสอบถามร้าน |
| `Agreements.otherName` | Name on the order: {order}. Signed by {name} | ชื่อในออเดอร์: {order} ผู้เซ็น: {name} |
| `Agreements.withdrawn` | Withdrawn {time} | ยกเลิกแล้ว {time} |
| `Agreements.withdrawnBy` | Withdrawn {time} by {name} | ยกเลิกแล้ว {time} โดย {name} |
| `Agreements.noPlateSend` | No plate chosen for {names}. Send it anyway? | ยังไม่ได้เลือกทะเบียนรถสำหรับ {names} ส่งเลยหรือไม่ |
| `Agreements.sendAnyway` | Send anyway | ส่งเลย |
| `Agreements.link.send` | Send to the customer's phone | ส่งไปที่มือถือลูกค้า |
| `Agreements.link.making` | Making the link… | กำลังสร้างลิงก์… |
| `Agreements.link.ready` | The link works until {time}, for one signature. Send it to the customer only. | ลิงก์ใช้ได้ถึง {time} เซ็นได้หนึ่งครั้ง ส่งให้ลูกค้าเท่านั้น |
| `Agreements.link.onlyNow` | You see it only now. | ลิงก์จะแสดงเฉพาะตอนนี้ |
| `Agreements.link.label` | Link | ลิงก์ |
| `Agreements.link.share` | Send | ส่ง |
| `Agreements.link.copy` | Copy link | คัดลอกลิงก์ |
| `Agreements.link.copied` | Copied | คัดลอกแล้ว |
| `Agreements.link.copyFailed` | It couldn't be copied. Press and hold the link. | คัดลอกไม่ได้ กรุณากดค้างที่ลิงก์ |
| `Agreements.link.open` | The link works until {time}. | ลิงก์ใช้ได้ถึง {time} |
| `Agreements.link.withdraw` | Withdraw | ยกเลิกลิงก์ |
| `Agreements.link.ended.withdrawn` | The link was withdrawn. | ลิงก์ถูกยกเลิกแล้ว |
| `Agreements.link.ended.over` | The link has run out. | ลิงก์หมดอายุแล้ว |
| `Agreements.link.ended.refused` | The link ended after too many wrong tries. | ลิงก์สิ้นสุดแล้วเพราะลองผิดหลายครั้งเกินไป |
| `Agreements.link.ended.customer` | The link ended: this order has another customer now. | ลิงก์สิ้นสุดแล้ว เพราะออเดอร์นี้เปลี่ยนลูกค้า |
| `Agreements.link.ended.maker` | The link no longer works. Send a new one. | ลิงก์ใช้ไม่ได้แล้ว กรุณาส่งลิงก์ใหม่ |
| `Agreements.link.erase` | Withdraw and erase | ยกเลิกและลบข้อมูล |
| `Agreements.link.eraseAsk` | This agreement then counts no more, and the name, the details and the signature are erased. It can't be undone. | สัญญานี้จะไม่มีผลอีกต่อไป และชื่อ ข้อมูล และลายเซ็นจะถูกลบ ไม่สามารถย้อนกลับได้ |
| `Agreements.link.eraseYes` | Erase | ลบ |
| `Agreements.link.problem.pickup_passed` | The pickup time has passed. Give it to the customer on your device. | เลยเวลารับรถแล้ว กรุณาให้ลูกค้าเซ็นบนเครื่องของคุณ |
| `Agreements.link.problem.too_many_links` | This shop has too many open links. Withdraw one first. | ร้านนี้มีลิงก์ที่ยังเปิดอยู่มากเกินไป กรุณายกเลิกลิงก์อื่นก่อน |
| `Agreements.link.problem.signed` | The customer signed meanwhile. | ลูกค้าเซ็นไปแล้วในระหว่างนี้ |
| `Agreements.link.problem.not_allowed` | Your role can't do this. | บทบาทของคุณทำสิ่งนี้ไม่ได้ |
| `Agreements.link.problem.try_again` | This order is busy. Please try again. | ออเดอร์นี้กำลังถูกใช้งาน กรุณาลองอีกครั้ง |
| `Agreements.link.problem.unknown` | No answer came back. Load the page again. | ไม่ได้รับคำตอบ กรุณาโหลดหน้าใหม่ |
| `Agreements.link.problem.other` | That didn't work. Load the page again. | ทำไม่สำเร็จ กรุณาโหลดหน้าใหม่ |
| `Agreements.noNameOnOrder` | No name on the order. Signed by {name} | ไม่มีชื่อในออเดอร์ ผู้เซ็น: {name} |
| `Agreements.link.eraseOutAsk` | A bike is out on this agreement. The signature and the name are gone for good. Erase it? | รถในสัญญานี้ยังอยู่กับลูกค้า ลายเซ็นและชื่อจะหายไปถาวร ต้องการลบหรือไม่ |
| `Agreements.link.problem.not_set_up` | This isn't set up yet | ยังไม่ได้ตั้งค่าส่วนนี้ |

Help, `docs/help/th/orders/sign-the-rental-agreement.md`: the part "บนมือถือของลูกค้าเอง".

## Papers and late rentals by email, Messages (26 Dec 2026)

`Emails.paper.*` is what a customer reads; the rest is for staff. The four words of Settings › Orders are changed ones.

| Key | English | Thai |
| --- | --- | --- |
| `OrderMail.send` | Send by email | ส่งทางอีเมล |
| `OrderMail.sendNow` | Send | ส่ง |
| `OrderMail.again` | Send again | ส่งอีกครั้ง |
| `OrderMail.sending` | Sending… | กำลังส่ง… |
| `OrderMail.to` | This email goes to | อีเมลนี้จะส่งถึง |
| `OrderMail.noEmail` | The customer has no email address. Add it to the customer first. | ลูกค้าไม่มีอีเมล กรุณาเพิ่มอีเมลให้ลูกค้าก่อน |
| `OrderMail.noReply` | Your shop has no email address for the customer's answer, so nothing can be sent. | ร้านของคุณยังไม่มีอีเมลสำหรับรับคำตอบจากลูกค้า จึงยังส่งไม่ได้ |
| `OrderMail.toLocations` | Add it in Locations | เพิ่มได้ที่ สาขา |
| `OrderMail.checkAddress` | Check the address well. | กรุณาตรวจอีเมลให้ดี |
| `OrderMail.state.waiting` | Email waiting to be sent. | อีเมลกำลังรอส่ง |
| `OrderMail.state.sent` | Emailed {time}. | ส่งอีเมลแล้ว {time} |
| `OrderMail.state.returned` | The email came back. | อีเมลถูกตีกลับ |
| `OrderMail.state.unclear` | We don't know if the email arrived. | ไม่แน่ใจว่าอีเมลถึงลูกค้าหรือไม่ |
| `OrderMail.state.not_sent` | The email wasn't sent. | อีเมลไม่ได้ถูกส่ง |
| `OrderMail.refused.other_customer` | Made for another customer, so it can't be emailed. | ออกให้ลูกค้าคนอื่น จึงส่งทางอีเมลไม่ได้ |
| `OrderMail.refused.to_check` | Check it first, then it can be emailed. | ตรวจสอบก่อน แล้วจึงส่งทางอีเมลได้ |
| `OrderMail.address.returned` | An email to this address came back. Is it right? | อีเมลที่ส่งไปที่อยู่นี้เคยถูกตีกลับ ที่อยู่ถูกต้องหรือไม่ |
| `OrderMail.address.complained` | This address reported an email from you as spam. | ที่อยู่นี้เคยแจ้งว่าอีเมลของร้านเป็นสแปม |
| `OrderMail.ask.sent` | It was emailed already, {time}. Send it once more? | ส่งทางอีเมลไปแล้ว {time} ต้องการส่งอีกครั้งหรือไม่ |
| `OrderMail.ask.unclear` | We don't know if the last one arrived. The customer may get it twice. | ไม่แน่ใจว่าอีเมลครั้งก่อนถึงหรือไม่ ลูกค้าอาจได้รับซ้ำ |
| `OrderMail.refusal.email_changed` | The customer's address has changed. Look at it again, then press Send. | อีเมลของลูกค้าเปลี่ยนแล้ว ตรวจดูอีกครั้งแล้วกดส่ง |
| `OrderMail.refusal.nothing_to_send` | This can't be sent any more: the order has changed. Nothing was sent. | ส่งไม่ได้แล้ว เพราะออเดอร์เปลี่ยนไป ยังไม่ได้ส่งอะไร |
| `OrderMail.refusal.already_sent` | It was sent already. Look at it again before you send it once more. | ส่งไปแล้ว กรุณาตรวจดูก่อนส่งอีกครั้ง |
| `OrderMail.refusal.may_have_been_sent` | The last one may have arrived. Look at it again before you send it once more. | อีเมลครั้งก่อนอาจถึงแล้ว กรุณาตรวจดูก่อนส่งอีกครั้ง |
| `OrderMail.refusal.not_allowed` | Your role can't send emails to customers. | สิทธิ์ของคุณส่งอีเมลถึงลูกค้าไม่ได้ |
| `OrderMail.refusal.try_again` | Someone else is working on this order. Nothing was sent: try again. | มีคนอื่นกำลังทำออเดอร์นี้อยู่ ยังไม่ได้ส่ง ลองอีกครั้ง |
| `OrderMail.refusal.no_answer` | No answer came back. Press Send again: the customer still gets it only once. | ไม่ได้รับคำตอบ กดส่งอีกครั้งได้ ลูกค้าจะได้รับเพียงครั้งเดียว |
| `OrderMail.refusal.sending_off` | Emails are switched off now. Nothing was sent. | ตอนนี้ปิดการส่งอีเมลอยู่ ยังไม่ได้ส่ง |
| `OrderMail.refusal.other` | It could not be sent. Nothing was sent. | ส่งไม่ได้ ยังไม่ได้ส่งอะไร |
| `OrderMail.top.returned` | An email to {email} came back. Ask the customer for the right address. Until it is changed, no email goes there by itself. | อีเมลที่ส่งถึง {email} ถูกตีกลับ กรุณาถามอีเมลที่ถูกต้องจากลูกค้า ระบบจะไม่ส่งอีเมลอัตโนมัติไปที่นี่จนกว่าจะเปลี่ยน |
| `OrderMail.top.complained` | {email} reported an email from you as spam. Until the address is changed, no email goes there by itself. | {email} แจ้งว่าอีเมลของร้านเป็นสแปม ระบบจะไม่ส่งอีเมลอัตโนมัติไปที่นี่จนกว่าจะเปลี่ยนอีเมล |
| `OrderMail.late.end_of_rental` | The rental has ended. | การเช่าสิ้นสุดแล้ว |
| `OrderMail.late.overdue_customer` | The rental is overdue. | การเช่าเกินกำหนดคืนแล้ว |
| `OrderMail.lateList.title` | Remind customers by email | เตือนลูกค้าทางอีเมล |
| `OrderMail.lateList.ended` | Rental ended | การเช่าสิ้นสุดแล้ว |
| `OrderMail.lateList.days` | {days, plural, one {# day late} other {# days late}} | {days, plural, other {เกินกำหนด # วัน}} |
| `OrderMail.lateList.order` | Order #{number} | ออเดอร์ #{number} |
| `OrderMail.messages` | {count, plural, one {Messages (#)} other {Messages (#)}} | {count, plural, other {ข้อความ (#)}} |
| `OrderMail.kind.booking_confirmed` | Booked | ยืนยันการจอง |
| `OrderMail.kind.booking_new` | New online booking | การจองออนไลน์ใหม่ |
| `OrderMail.kind.booking_canceled` | Booking canceled | ยกเลิกการจอง |
| `OrderMail.kind.end_of_rental` | Rental ended | การเช่าสิ้นสุด |
| `OrderMail.kind.overdue_customer` | Rental overdue | เกินกำหนดคืน |
| `OrderMail.kind.overdue_staff` | Overdue alert | แจ้งเตือนเกินกำหนด |
| `OrderMail.kind.paper` | Paper | เอกสาร |
| `OrderMail.kind.agreement` | Signed agreement | สัญญาที่ลงนามแล้ว |
| `OrderMail.toShop` | Your shop | ร้านของคุณ |
| `OrderMail.toDeleted` | A deleted customer | ลูกค้าที่ถูกลบแล้ว |
| `OrderMail.toEarlier` | {name}, at an earlier address | {name} ที่อีเมลเดิม |
| `OrderMail.stands.waiting` | Waiting to be sent | กำลังรอส่ง |
| `OrderMail.stands.sent` | Sent | ส่งแล้ว |
| `OrderMail.stands.unclear` | May have been sent | อาจส่งแล้ว |
| `OrderMail.stands.not_sent` | Not sent | ไม่ได้ส่ง |
| `OrderMail.came.returned` | Came back | ถูกตีกลับ |
| `OrderMail.came.complained` | Reported as spam | ถูกแจ้งว่าเป็นสแปม |
| `OrderMail.why.address_changed` | The customer's address changed before it went. | อีเมลของลูกค้าเปลี่ยนก่อนส่ง |
| `OrderMail.why.address_returned` | This address sent an earlier email back. | ที่อยู่นี้เคยตีกลับอีเมล |
| `OrderMail.text` | Show the text | ดูข้อความ |
| `OrderMail.refusal.other_customer` | This was made for another customer, so it can't be emailed. Nothing was sent. | เอกสารนี้ออกให้ลูกค้าคนอื่น จึงส่งทางอีเมลไม่ได้ ยังไม่ได้ส่งอะไร |
| `OrderMail.refusal.to_check` | This has to be checked first. Nothing was sent. | ต้องตรวจสอบก่อน ยังไม่ได้ส่งอะไร |
| `OrderMail.refusal.no_email` | The customer has no email address any more. Nothing was sent. | ลูกค้าไม่มีอีเมลแล้ว ยังไม่ได้ส่งอะไร |
| `OrderMail.refusal.no_reply_address` | Your shop has no email address for the customer's answer. Add it in Locations. Nothing was sent. | ร้านของคุณยังไม่มีอีเมลให้ลูกค้าตอบกลับ เพิ่มได้ที่ สาขา ยังไม่ได้ส่งอะไร |
| `OrderMail.refusal.too_many_today` | Too many emails today. Try again tomorrow. | วันนี้ส่งอีเมลครบจำนวนแล้ว ลองอีกครั้งพรุ่งนี้ |
| `OrderMail.canceledSince` | Canceled since. | ถูกยกเลิกหลังจากส่ง |
| `OrderMail.withdrawnSince` | Withdrawn since. | ถูกยกเลิกหลังจากส่ง |
| `OrderMail.instead` | The right one now: {what} | ฉบับที่ถูกต้องตอนนี้: {what} |
| `OrderMail.shop.returned` | An email to your shop's own address {email} came back, so alerts may not reach you. | อีเมลที่ส่งถึงอีเมลของร้าน {email} ถูกตีกลับ การแจ้งเตือนอาจไม่ถึงคุณ |
| `OrderMail.shop.complained` | {email}, your shop's own address, reported an email from us as spam, so alerts may not reach you. | {email} ซึ่งเป็นอีเมลของร้าน แจ้งว่าอีเมลจากเราเป็นสแปม การแจ้งเตือนอาจไม่ถึงคุณ |
| `OrderMail.shop.change` | Change the address in Locations | เปลี่ยนอีเมลได้ที่ สาขา |
| `OrderActions.refusal.too_many_today` | Too many emails today. Try again tomorrow. | วันนี้ส่งอีเมลครบจำนวนแล้ว ลองอีกครั้งพรุ่งนี้ |
| `Emails.paper.TI.subject` | Your tax invoice {number} from {shop} | ใบกำกับภาษีเลขที่ {number} จาก {shop} |
| `Emails.paper.TI.body` | Thank you for your payment of {amount} on {date}. Your tax invoice is attached. | ขอบคุณสำหรับการชำระเงิน {amount} เมื่อวันที่ {date} ใบกำกับภาษีอยู่ในไฟล์แนบ |
| `Emails.paper.RC.subject` | Your receipt {number} from {shop} | ใบเสร็จรับเงินเลขที่ {number} จาก {shop} |
| `Emails.paper.RC.body` | Thank you for your payment of {amount} on {date}. Your receipt is attached. | ขอบคุณสำหรับการชำระเงิน {amount} เมื่อวันที่ {date} ใบเสร็จรับเงินอยู่ในไฟล์แนบ |
| `Emails.paper.CN.subject` | Your credit note {number} from {shop} | ใบลดหนี้เลขที่ {number} จาก {shop} |
| `Emails.paper.CN.body` | We gave you back {amount} on {date}. Your credit note is attached. | ทางร้านคืนเงิน {amount} ให้คุณแล้วเมื่อวันที่ {date} ใบลดหนี้อยู่ในไฟล์แนบ |
| `Emails.paper.RF.subject` | Your refund receipt {number} from {shop} | ใบรับเงินคืนเลขที่ {number} จาก {shop} |
| `Emails.paper.RF.body` | We gave you back {amount} on {date}. Your refund receipt is attached. | ทางร้านคืนเงิน {amount} ให้คุณแล้วเมื่อวันที่ {date} ใบรับเงินคืนอยู่ในไฟล์แนบ |
| `Emails.paper.DP.subject` | Your deposit slip {number} from {shop} | ใบรับเงินประกันความเสียหายเลขที่ {number} จาก {shop} |
| `Emails.paper.DP.body` | We received your deposit of {amount} on {date}. Your deposit slip is attached. | ทางร้านได้รับเงินประกัน {amount} แล้วเมื่อวันที่ {date} ใบรับเงินประกันความเสียหายอยู่ในไฟล์แนบ |
| `Emails.paper.DR.subject` | Your deposit return slip {number} from {shop} | ใบคืนเงินประกันความเสียหายเลขที่ {number} จาก {shop} |
| `Emails.paper.DR.body` | We gave you back {amount} of your deposit on {date}. Your deposit return slip is attached. | ทางร้านคืนเงินประกัน {amount} ให้คุณแล้วเมื่อวันที่ {date} ใบคืนเงินประกันความเสียหายอยู่ในไฟล์แนบ |
| `Emails.paper.INV.subject` | Your invoice {number} from {shop} | ใบแจ้งหนี้เลขที่ {number} จาก {shop} |
| `Emails.paper.INV.body` | Your invoice of {date} for {amount} is attached. | ใบแจ้งหนี้วันที่ {date} จำนวน {amount} อยู่ในไฟล์แนบ |
| `Emails.paper.agreement.subject` | Your rental agreement with {shop} | สัญญาเช่าของคุณกับ {shop} |
| `Emails.paper.agreement.body` | Your signed rental agreement is attached. | สัญญาเช่าที่คุณลงนามแล้วอยู่ในไฟล์แนบ |
| `Settings.orders.alerts.customerDays` | Remind staff to email the customer after (days) | เตือนพนักงานให้ส่งอีเมลถึงลูกค้าหลังจาก (วัน) |
| `Settings.orders.alerts.customerDaysHelp` | Optional, in the same way. Blank: no reminders to email. | ไม่บังคับ ใส่แบบเดียวกัน เว้นว่าง: ไม่เตือนให้ส่งอีเมล |
| `Settings.orders.alerts.endOfRental` | Remind staff to send an email when a rental ends and the vehicle is not back | เตือนพนักงานให้ส่งอีเมลเมื่อหมดเวลาเช่าแต่ยังไม่คืนรถ |
| `Settings.orders.alerts.endOfRentalHelp` | It goes only when someone presses Send, on the order or on the Dashboard under Late. | อีเมลจะส่งเมื่อมีคนกดส่งเท่านั้น ที่ออเดอร์หรือที่แดชบอร์ดในแท็บล่าช้า |

## Payment link (part 6b of card payments)

The window on the order page (`PaymentLink`) and the customer's own page (`PayLink`).

| Key | English | Thai |
| --- | --- | --- |
| `PaymentLink.title` | Payment link | ลิงก์ชำระเงิน |
| `PaymentLink.opening` | Opening… | กำลังเปิด… |
| `PaymentLink.howMuch` | How much? | จำนวนเท่าไร |
| `PaymentLink.part.open` | Everything that is open | ยอดค้างชำระทั้งหมด |
| `PaymentLink.part.share` | A percentage | เป็นเปอร์เซ็นต์ |
| `PaymentLink.part.amount` | Another amount | จำนวนอื่น |
| `PaymentLink.percent` | Percent of the order | เปอร์เซ็นต์ของออเดอร์ |
| `PaymentLink.amount` | Amount ({currency}) | จำนวนเงิน ({currency}) |
| `PaymentLink.comesTo` | {amount}, what is paid already taken off | {amount} หักยอดที่ชำระแล้ว |
| `PaymentLink.tooMuch` | Between 0 and {amount} | ระหว่าง 0 ถึง {amount} |
| `PaymentLink.endsOld` | The link you sent before stops working. | ลิงก์ที่ส่งไปก่อนหน้านี้จะใช้ไม่ได้อีก |
| `PaymentLink.make` | Make the link | สร้างลิงก์ |
| `PaymentLink.making` | Making… | กำลังสร้าง… |
| `PaymentLink.qr` | QR code of the payment link | คิวอาร์โค้ดของลิงก์ชำระเงิน |
| `PaymentLink.until` | Until {date}, or until it is paid | ใช้ได้ถึง {date} หรือจนกว่าจะชำระ |
| `PaymentLink.checking` | The bank is checking a payment. Please don't take it again. | ธนาคารกำลังตรวจสอบการชำระเงิน กรุณาอย่ารับเงินซ้ำ |
| `PaymentLink.nothing` | Nothing to pay right now. | ตอนนี้ไม่มียอดที่ต้องชำระ |
| `PaymentLink.copy` | Copy link | คัดลอกลิงก์ |
| `PaymentLink.copied` | Copied | คัดลอกแล้ว |
| `PaymentLink.send` | Send | ส่ง |
| `PaymentLink.other` | Another amount | จำนวนอื่น |
| `PaymentLink.withdraw` | Withdraw | ยกเลิกลิงก์ |
| `PaymentLink.sure` | The customer can't pay with this link any more. | ลูกค้าจะชำระด้วยลิงก์นี้ไม่ได้อีก |
| `PaymentLink.keep` | Keep it | เก็บไว้ |
| `PaymentLink.withdrawing` | Withdrawing… | กำลังยกเลิก… |
| `PaymentLink.paid` | Paid | ชำระแล้ว |
| `PaymentLink.over` | This link has ended. | ลิงก์นี้ใช้ไม่ได้แล้ว |
| `PaymentLink.newLink` | New link | ลิงก์ใหม่ |
| `PaymentLink.done` | Done | เสร็จสิ้น |
| `PaymentLink.again` | Try again | ลองอีกครั้ง |
| `PaymentLink.refused.not_allowed` | You can't make a payment link. | คุณไม่มีสิทธิ์สร้างลิงก์ชำระเงิน |
| `PaymentLink.refused.nothing_to_pay` | Nothing is open on this order. | ออเดอร์นี้ไม่มียอดค้างชำระ |
| `PaymentLink.refused.overpayment` | That is more than is open now. Close this window and look again. | มากกว่ายอดค้างชำระตอนนี้ กรุณาปิดหน้าต่างนี้แล้วดูใหม่ |
| `PaymentLink.refused.reserve_first` | Reserve the order first. | กรุณาจองออเดอร์ก่อน |
| `PaymentLink.refused.order_closed` | This order is closed. | ออเดอร์นี้ปิดแล้ว |
| `PaymentLink.refused.no_account` | The shop can't take online payments. | ร้านยังรับชำระเงินออนไลน์ไม่ได้ |
| `PaymentLink.refused.no_answer` | No answer came back. Try again: it won't make a second link. | ไม่ได้รับคำตอบ กรุณาลองอีกครั้ง จะไม่มีลิงก์ซ้ำ |
| `PaymentLink.refused.try_again` | Someone else was working on this order. Try again. | มีคนอื่นกำลังทำงานกับออเดอร์นี้ กรุณาลองอีกครั้ง |
| `PaymentLink.refused.failed` | This didn't work. Try again later. | ทำรายการไม่สำเร็จ กรุณาลองใหม่ภายหลัง |
| `PayLink.title` | Payment | ชำระเงิน |
| `PayLink.pay` | Pay | ชำระเงิน |
| `PayLink.opening` | Opening… | กำลังเปิด… |
| `PayLink.paid` | Paid. Thank you. | ชำระแล้ว ขอบคุณ |
| `PayLink.checking` | We are checking your payment. Please don't pay again. | กำลังตรวจสอบการชำระเงินของคุณ กรุณาอย่าชำระซ้ำ |
| `PayLink.nothing` | Nothing to pay. | ไม่มียอดที่ต้องชำระ |
| `PayLink.over` | This link has ended. Ask the shop for a new link. | ลิงก์นี้ใช้ไม่ได้แล้ว กรุณาขอลิงก์ใหม่จากร้าน |
| `PayLink.unread` | This can't be shown right now. | ตอนนี้แสดงข้อมูลไม่ได้ |
| `PayLink.notOpened` | The payment page didn't open. Try again. | เปิดหน้าชำระเงินไม่สำเร็จ กรุณาลองอีกครั้ง |
| `PayLink.lookAgain` | Look again | ดูอีกครั้ง |
| `PayLink.back` | Thank you. If you paid, the shop sees it. To look again, open the link you were sent. | ขอบคุณ หากคุณชำระแล้ว ร้านจะเห็นการชำระเงิน หากต้องการดูอีกครั้ง ให้เปิดลิงก์ที่ได้รับ |
| `PayLink.partPaid` | Your payment has arrived. This is still open: | ได้รับการชำระเงินของคุณแล้ว ยอดที่ยังค้างชำระ: |
| `PayLink.wait` | Try again in a minute. | กรุณาลองใหม่ในอีกหนึ่งนาที |
| `PayLink.later` | Try again in a few minutes. | กรุณาลองใหม่ในอีกสองสามนาที |

## Undo payment (25 Dec 2026)

New Thai in `apps/platform/messages/th.json`, a draft for Korn: "Undo" on a payment typed wrong, on the same day before the cash close, its one question, and why it is refused.

| Key | English | Thai |
| --- | --- | --- |
| `OrderPage.payments.undone` | Undone | ย้อนแล้ว |
| `OrderActions.history.paymentUndone` | Payment undone | ย้อนรายการชำระเงินแล้ว |
| `OrderActions.history.depositUndone` | Deposit undone | ย้อนรายการรับเงินมัดจำแล้ว |
| `OrderActions.undo.undo` | Undo | ย้อน |
| `OrderActions.undo.ask` | Take back {amount}, {way}, {time}? | ย้อนรายการ {amount} {way} เวลา {time} ใช่ไหม |
| `OrderActions.undo.askDeposit` | Take back the deposit {amount}, {way}, {time}? | ย้อนรายการเงินมัดจำ {amount} {way} เวลา {time} ใช่ไหม |
| `OrderActions.undo.what` | Undo payment | ย้อนรายการชำระเงิน |
| `OrderActions.undo.whatDeposit` | Undo deposit | ย้อนรายการรับเงินมัดจำ |
| `OrderActions.undo.bank` | Cancel it on the bank's terminal too. | ให้ยกเลิกรายการที่เครื่องรูดบัตรของธนาคารด้วย |
| `OrderActions.undo.paper` | Its paper is canceled. Take back a printed one. | เอกสารของรายการนี้จะถูกยกเลิก หากพิมพ์ให้ลูกค้าแล้ว ให้ขอคืน |
| `OrderActions.undo.way.cash` | cash | เงินสด |
| `OrderActions.undo.way.transfer` | transfer | โอนเงิน |
| `OrderActions.undo.way.card` | card (online) | บัตร (ออนไลน์) |
| `OrderActions.undo.way.promptpay` | PromptPay | พร้อมเพย์ |
| `OrderActions.undo.way.terminal` | credit card | บัตรเครดิต |
| `OrderActions.undo.way.deposit` | from the deposit | หักจากเงินมัดจำ |
| `OrderActions.undo.way.other` | other | วิธีอื่น |
| `OrderActions.refusal.undo_not_possible` | Only a payment or a deposit taken can be undone. | ย้อนได้เฉพาะรายการชำระเงินหรือรายการรับเงินมัดจำ |
| `OrderActions.refusal.undo_provider` | This payment was confirmed online. It can't be undone: refund it. | รายการนี้ยืนยันผ่านระบบออนไลน์แล้ว ย้อนไม่ได้ ให้คืนเงินแทน |
| `OrderActions.refusal.undo_from_deposit` | This was kept from the deposit. It can't be undone: refund it. | รายการนี้หักจากเงินมัดจำ ย้อนไม่ได้ ให้คืนเงินแทน |
| `OrderActions.refusal.undo_already` | It was undone already. | รายการนี้ถูกย้อนไปแล้ว |
| `OrderActions.refusal.undo_has_refund` | Money was already given back, kept or charged back from this payment. It can't be undone. | มีการคืนเงิน เก็บเงินไว้ หรือปฏิเสธการชำระจากรายการนี้แล้ว จึงย้อนไม่ได้ |
| `OrderActions.refusal.undo_deposit_used` | Part of this deposit was given back or kept already. It can't be undone. | เงินมัดจำนี้ถูกคืนหรือหักไปบางส่วนแล้ว จึงย้อนไม่ได้ |
| `OrderActions.refusal.undo_credit_used` | Money of this payment pays for something else on the order now. It can't be undone: refund it. | เงินของรายการนี้ถูกใช้ชำระรายการอื่นในออเดอร์แล้ว ย้อนไม่ได้ ให้คืนเงินแทน |
| `OrderActions.refusal.undo_day_over` | A payment can be undone only on its own day. Refund it instead. | ย้อนรายการได้เฉพาะในวันเดียวกับที่รับเงิน ให้คืนเงินแทน |
| `OrderActions.refusal.undo_cash_closed` | The day's cash is closed. Reopen the cash close first, or refund it. | ปิดยอดเงินสดของวันนี้แล้ว โปรดเปิดยอดอีกครั้งก่อน หรือคืนเงินแทน |
| `OrderActions.refusal.undo_vat_mismatch` | The VAT of this payment doesn't come out even. Nothing was undone: refund it. | ยอด VAT ของรายการนี้ไม่ลงตัว ยังไม่ได้ย้อนรายการ ให้คืนเงินแทน |
| `OrderActions.refusal.undo_newer_deposit` | Undo the newer deposit first. | ย้อนรายการเงินมัดจำที่ใหม่กว่าก่อน |
| `Reports.line.payment_undone` | Payment undone | ย้อนรายการชำระเงินแล้ว |
| `Reports.line.deposit_undone` | Deposit undone | ย้อนรายการรับเงินมัดจำแล้ว |
| `Reports.byMethod.movedUndone` | Received {received} · Refunded {refunded} · Undone {undone} | รับ {received} · คืน {refunded} · ย้อน {undone} |
| `Reports.deposits.movedUndone` | Taken {taken} · Given back {back} · Undone {undone} | รับ {taken} · คืน {back} · ย้อน {undone} |
| `Cash.lines.payment_undone` | Payment undone | ย้อนรายการชำระเงินแล้ว |
| `Cash.lines.deposit_undone` | Deposit undone | ย้อนรายการรับเงินมัดจำแล้ว |
| `Cash.undone` | Undone | ย้อน |
