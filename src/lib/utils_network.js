import {useConfigStore} from "../stores/config";
import {usePreferenceStore} from "../stores/preference";
import utilsMisc from "./utils_misc";

import short from 'short-uuid'
const translator = short();

/**
 * Returns an Authorization header object if an SSO JWT is stored.
 * Merge this into fetch options headers for util-service requests.
 * @return {object} - e.g. { 'Authorization': 'Bearer <token>' } or {}
 */
function getAuthHeaders() {
  const token = window.localStorage.getItem('marva_jwt')
  if (token) {
    return { 'Authorization': 'Bearer ' + token }
  }
  return {}
}

const utilsNetwork = {

    // where to look for the string
    possibleLabelURIs: [
        'http://www.loc.gov/mads/rdf/v1#authoritativeLabel',
        'http://www.w3.org/2004/02/skos/core#prefLabel',
        'http://www.w3.org/2000/01/rdf-schema#label'
    ],


    // a cache to keep previosuly requested vocabularies and lookups in memory for use again
    lookupLibrary : {},

    //Controllers to manage searches
    controllers: { // there's got to be a better way
      "controllerPrimary": new AbortController(),
      "controllerSecondary": new AbortController(),
      "controllerMisc": new AbortController(),

      "controllerNames": new AbortController(),
      "controllerNamesGeo": new AbortController(),
      "controllerNamesSubdivision": new AbortController(),
      "controllerSubjectsSimple": new AbortController(),
      "controllerSubjectsSimpleComplex": new AbortController(),
      "controllerPayloadSubjectsSimpleSubdivision": new AbortController(),
      "controllerHierarchicalGeographic": new AbortController(),
      "controllerHubsAnchored": new AbortController(),
      "controllerHubsKeyword": new AbortController(),
      "controllerHierarchicalGeographicLCSH": new AbortController(),
      "controllerCyak": new AbortController(),
      "exactName": new AbortController(),
      "exactSubject": new AbortController(),
      "lccnSearchController": new AbortController(),
    },
    subjectSearchActive: false,

    /**
    * processes the data returned from id vocabularies
    *
    * @async
    * @param {array} uris - the id vocabulary to query
    * @return {object} - returns the results processing
    */
    loadSimpleLookup: async function(uris){
        // TODO make this better for multuple lookup list (might not be needed)
        if (!Array.isArray(uris)){
          uris=[uris]
        }
        for (let uri of uris){
          let url = uri
          // TODO more checks here
          if (!uri.includes('.json') && !uri.includes("suggest2")){
              url = url + '.json'
          }

          if (!this.lookupLibrary[uri]){
              let data = await this.fetchSimpleLookup(url)
              data = this.simpleLookupProcess(data,uri)
              this.lookupLibrary[uri] = data
              return data
          }else{
              return this.lookupLibrary[uri]
          }

        }
    },


    /**
    * processes the data returned
    *
    * @async
    * @param {array} data - the results from the vocabulary data endpoint
    * @param {boolean} parentURI - the URI to look for in extacting the values
    * @return {object} - returns the results processing
    */

    simpleLookupProcess: function(data,parentURI){
        let dataProcessed = {
            // all the URIs will live here but also the metadata obj about the uris
            metadata : {
                uri: parentURI,
                values: {}
            }

        }

        if (Array.isArray(data)){
            // basic ID simple Lookup response
            // assume anything in this array is a possible value except
            // something that has the parent URI

            data.forEach((d)=>{
                let label = null
                let labelData = null                // it has a URI and that URI is not the parent uri
                // assume it is one of the values we want
                // also skip any blank nodes

                // the length of the @id should be more than parentId for the elements that should be included
                let parentUriLength = parentURI.split("/").length
                let dIdLength = d['@id'].split("/").length

                // if (d['@id'] && d['@id'] != parentURI && !d['@id'].includes('_:') ){
                if (d['@id'] && dIdLength > parentUriLength && !d['@id'].includes('_:') ){

                    this.possibleLabelURIs.forEach((labelURI)=>{
                        // if it has this label URI and does not yet have a label
                        if (d[labelURI] && !dataProcessed[d['@id']]){

                            label = this.returnValue(d[labelURI])

                            let labelWithCode = []
                            // build the metadata for each item that will go along it with structured fields
                            let metadata = {uri:d['@id'], label: [], code: [], displayLabel: [] }
                            label.forEach((l)=>{
                                labelWithCode.push(`${l} (${d['@id'].split('/').pop()})`)
                                metadata.displayLabel.push(`${l.trim()} (${d['@id'].split('/').pop()})`)

                                metadata.label.push(l.trim())
                                metadata.code.push(d['@id'].split('/').pop())

                            })
                            labelData = metadata
                            label = labelWithCode
                        }
                    })
                } else if (parentURI.includes("suggest2") && d.uri && d.aLabel) {
                  this.possibleLabelURIs.forEach((result)=>{
                    // if it has this label URI and does not yet have a label
                    if ( !dataProcessed[result.uri] ){

                        label = d.aLabel

                        let labelWithCode = []
                        // build the metadata for each item that will go along it with structured fields
                        let metadata = {uri:d.uri, label: [], code: [], displayLabel: [] }
                        label.forEach((l)=>{
                            labelWithCode.push(`${l} (${d.uri.split('/').pop()})`)
                            metadata.displayLabel.push(`${l.trim()} (${d.uri.split('/').pop()})`)

                            metadata.label.push(l.trim())
                            metadata.code.push(d.uri.split('/').pop())

                        })
                        labelData = metadata
                        label = labelWithCode
                    }
                })
                }else if (d['http://id.loc.gov/ontologies/RecordInfo#recordStatus']){
                    // this is just a record info blank node, skip it
                    return false
                }else{

                    // this is the parent uri obj in the response, skip it
                    return false
                }

                if (label === null){
                    console.error('lookupUtility: Was expecting this to have a label', d)
                    return false
                }

                dataProcessed[d['@id']] = label
                dataProcessed.metadata.values[d['@id']] = labelData
            })


        }else{

            // TODO more use cases
            dataProcessed = data
        }

        return dataProcessed
    },


    /**
    * Does a suggest2 lookup against ID provided the vocabulary to look into
    *
    * @async
    * @param {string} uris - the uri(s) to the ID vocabulary to search
    * @param {boolean} keyword - the query term
    * @return {object} - returns the result of the suggest search
    */

    loadSimpleLookupKeyword: async function(uris,keyword,inclueUsage){
      if (!Array.isArray(uris)){
        uris=[uris]
      }

      let results = {metadata:{ uri:uris[0]+'KEYWORD', values:{}  }}
      for (let uri of uris){


        // build the url,  dont end in a slash
        if (uri.at(-1) == '/'){
          uri[-1] = ''
        }

        // if we are in production do a special check here to use internal servers
        let returnUrls = useConfigStore().returnUrls
        if (returnUrls.env == "production"){
          uri = uri.replace('http://id.loc.gov/', returnUrls.id)
          uri = uri.replace('https://id.loc.gov/', returnUrls.id)
        }

        let url = `${uri}/suggest2/?q=${keyword}&count=50`
        if (inclueUsage){
          url = url + "&usage=true"
        }

        let r = await this.fetchSimpleLookup(url)

        if (r.hits && r.hits.length==0){
          url = `${uri}/suggest2/?q=${keyword}&count=50&searchtype=keyword`
          if (inclueUsage){
            url = url + "&usage=true"
          }
          r = await this.fetchSimpleLookup(url)
        }


        if (r.hits && r.hits.length>0){
          for (let hit of r.hits){
            results.metadata.values[hit.uri] = {uri:hit.uri, label: [hit.suggestLabel], authLabel:hit.aLabel, code: (hit.code) ? hit.code.split(" ") : [], displayLabel: [hit.suggestLabel], contributions: (hit.contributions) ? hit.contributions : null, more: (hit.more) ? hit.more : {}}
            results[hit.uri] = [hit.suggestLabel.includes("USE") ? hit.aLabel : hit.suggestLabel]
          }

        }

      }

      this.lookupLibrary[uris[0]+'KEYWORD'] = results

      return results
    },

    /**
     * Get the exact match from the known-label lookup. This only really returns a header with the URL for the term.
     * We've got to get that URL and then get the madsrdf for it and process that to get the details for the term.
     *
     * @async
     * @param {string} url - the URL to ask for, if left blank it just pulls in the profiles
     * @param {signal} signal - signal that will be used to abort the call if needed
     * @return {object|string} - returns the JSON object parsed into JS Object or the text body of the response depending if it is json or not
     */
    fetchExactLookup: async function(url, signal=null){

      // can't use firewall servers on bibframe.org
      if (useConfigStore().returnUrls.publicEndpoints == true || usePreferenceStore().catInitals == 'mattdev'){
        url = url.replace(/https:\/\/preprod[-0-9]*\.id/i,'https://id')
      }


      let options = {signal: signal}
      let response = await fetch(url,options);

      let results
      try {
        let id = response.headers.get("x-uri").split("/").at(-1)
        let payload = {
            processor: 'lcAuthorities',
            url: ["https://id.loc.gov/suggest2/?q="+id + "&memberOf=-http://id.loc.gov/entities/subjects/collection_SubjectEntities&memberOf=-http://id.loc.gov/entities/subjects/ChildrensSubjectEntities"],
            searchValue: id,
            subjectSearch: true,
            signal: this.controllers.controllerPrimary.signal,
        }
        results = await this.searchComplex(payload)
      } catch(err){
        return []
      }

      return results
    },
    /**
    * The lower level function used by a lot of other fuctions to make fetch calls to pull in data
    *
    * fetches the profile data from supplied URL or from the config URL if empty
    * @async
    * @param {string} url - the URL to ask for, if left blank it just pulls in the profiles
    * @param {boolean} json - if defined and true will treat the call as a json request, addding some headers to ask for json
    * @param {signal} signal - signal that will be used to abort the call if needed
    * @param {object} status - optional object that will be populated with the HTTP status of the response (status.code, status.ok, status.url, status.error)
    * @return {object|string} - returns the JSON object parsed into JS Object or the text body of the response depending if it is json or not
    */
    fetchSimpleLookup: async function(url, json, signal=null, status=null) {
      url = url || config.profileUrl
      if (url.includes("id.loc.gov")){
        url = url.replace('http://','https://')
      }

      // if we use the memberOf there might be a id URL in the params, make sure its not https
      url = url.replace('memberOf=https://id.loc.gov/','memberOf=http://id.loc.gov/')
      url = url.replace('memberOf=-https://id.loc.gov/','memberOf=-http://id.loc.gov/')


      // can't use firewall servers on bibframe.org
      if (useConfigStore().returnUrls.publicEndpoints == true || usePreferenceStore().catInitals == 'mattdev'){
        url = url.replace(/https:\/\/preprod[-0-9]*\.id/i,'https://id')
      }

      let options = {signal: signal}
      if (json){
        options = {headers: {'Content-Type': 'application/json', 'Accept': 'application/json'}, mode: "cors", signal: signal}
      }
      // Add auth headers for util-service requests, but not for id.loc.gov / preprod id.loc.gov (except preprod-3001)
      const isIdLocGov = /^https:\/\/(preprod(-(?!3001)\d+)?\.)?id\.loc\.gov/i.test(url)
      if (!isIdLocGov) {
        const authHdrs = getAuthHeaders()
        if (Object.keys(authHdrs).length > 0) {
          options.headers = { ...options.headers, ...authHdrs }
        }
      }

      // console.log("url:",url)
      // console.log('options:',options)
      let data = null
      try{
        let response = await fetch(url,options);
        if (status){
          status.code = response.status
          status.ok = response.ok
          status.url = url
        }
        if (response.status == 404){
          return false
        }
        if (url.includes('.rdf') || url.includes('.xml') || url.includes('.html') || url.includes('.txt')){
          data =  await response.text()
        }else{
          data =  await response.json()
        }
        return  data;
      }catch(err){
        //alert("There was an error retriving the record from:",url)

        if (err.name == 'AbortError'){
          // don't do anything
          // console.error("There was an error retriving the record from ", url, ". Likely from the search being aborted because the user was typing.");
        }else{
          console.error(err)
          if (status && !status.code){
            // the request itself failed (network error, etc.) rather than the server answering with an error code
            status.error = err
            status.ok = false
            status.url = url
          }
        }
        return false
        // Handle errors here
      }
    },


    // returns the literal value based on the jsonld structure
    returnValue: function(input){
      let targetLang = useConfigStore().returnUrls.simpleLookupLang
      let value = []
      let match = false
      if (Array.isArray(input)){
          input.forEach((v)=>{
            if (typeof v === 'object'){
              if (v['@value']){
                  if (v['@language'] && v['@language'] == targetLang){
                    value.push(v['@value'])
                    match = true
                  } else if (!match){
                    value.push(v['@value'])
                  }
              }else{
                  console.warn('lookupUtility: lookup parse error, Was expecting a @value in this object:',v)
              }
            }else if (typeof v === 'string' || typeof v === 'number'){
                value.push(v)
            }else{
                console.warn('lookupUtility: lookup parse error, Was expecting some sort of value here:',v)
            }
          })
      }
      return value
  },



    /**
    * Payload to pass to searchComplex
    * @typedef {searchPayload} searchPayload
    * @property {string} processor - flag to tell how to process the results, can be "lcAuthorities" or "wikidataAPI"
    * @property {string} searchValue - the search value being searched for
    * @property {array} url - array of urls to use
    */

    /**
    * A single result from searchComplex
    * @typedef {searchComplexResult} searchComplexResult
    * @property {string} label - the authorative label
    * @property {string} suggestLabel - the suggest label
    * @property {string} uri - the URI to the resource
    * @property {boolean} literal - if its a literal response or not, the literal is often added in there as an option
    * @property {boolean} depreciated - if true the term is depreciated according to the service
    * @property {string} extra - any other extra info to make available in the interface
    */

    /**
     * Tries to find the exact match of a term using the known-label lookup
     * @param {object} - the {@link searchPayload} to look for
     */
    searchExact: async function(searchPayload){
      let urlTemplate = searchPayload.url
      if (searchPayload.searchValue.length >= 3){
        let r = await this.fetchExactLookup(urlTemplate[0], searchPayload.signal)
        return r
      }
      return []
    },


    nacoLccn: async function(){

      let returnUrls = useConfigStore().returnUrls

      let r = await fetch(returnUrls.util + 'lccnnaco', { headers: getAuthHeaders() })

      let data = await r.json()
      return data.id

    },

    systemStatus: async function(){

      let returnUrls = useConfigStore().returnUrls

      let r = await fetch(returnUrls.util + 'status', { headers: getAuthHeaders() })

      let data = await r.json()
      return data

    },

    recordHistory: async function(bibid){
      if (bibid){
        let returnUrls = useConfigStore().returnUrls
        let r = await fetch(returnUrls.util + 'history' + '/' + bibid, { headers: getAuthHeaders() })
        let data = await r.json()
        return data
      }
      return false
    },

    getMarva001: async function(){
      let returnUrls = useConfigStore().returnUrls

      try {
        let r = await fetch(returnUrls.util + 'marva001', { headers: getAuthHeaders() })
        let data = await r.json()
        return data.marva001
      } catch(err) {
        console.warn("Couldn't get 001")
        return "0000000000"
      }
    },

    searchBibId: async function(bibid){
      if (this.subjectSearchActive){
        this.controllers["lccnSearchController"].abort()
        this.controllers["lccnSearchController"] = new AbortController()
      }
      this.subjectSearchActive = true

      let url = "https://id.loc.gov/resources/instances/"
      if (useConfigStore().returnUrls.displayLCOnlyFeatures){
        url = "https://preprod-8080.id.loc.gov/resources/instances/"
      }
      url = url + bibid.trim()
      let result = await fetch(
        url,
        {
          method: 'GET',
          signal: this.controllers["lccnSearchController"].signal
        }
      )
      this.subjectSearchActive = false
      return result
    },

    searchLccn: async function name(lccn, other=false) {
      if (this.subjectSearchActive){
        this.controllers["lccnSearchController"].abort()
        this.controllers["lccnSearchController"] = new AbortController()
      }
      this.subjectSearchActive = true

      let url = "https://id.loc.gov/resources/instances/identifier/"
      if (useConfigStore().returnUrls.displayLCOnlyFeatures){
        url = "https://preprod-8080.id.loc.gov/resources/instances/identifier/"
      }

      url = url + lccn.trim() // 32026102

      if (!other){
        url = url + "?field=lccn"
      } else if (other == 'oclc'){
        url = url + "?field=oclcnum"
      }

      url = url + "&blastdacache=" + Date.now()


      let result = await fetch(
        url,
        {
          method: 'HEAD',
          signal: this.controllers["lccnSearchController"].signal
          // redirect: 'manual',
          // mode: 'cors',
          // headers: {
          //   'Access-Control-Expose-Headers': 'x-preflabel',
          //   'access-control-allow-headers': 'x-preflabel'
          // }
        }
      )

      this.subjectSearchActive = false

      return result
    },

    /**
    * Looks for instances by LCCN against ID, returns into for them to be displayed and load the resource
    * @param {searchPayload} searchPayload - the {@link searchPayload} to look for
    * @param {allowAbort} --
    * @return {array} - An array of {@link searchComplexResult} results. Any backend HTTP errors (4xx/5xx or a failed request) are
    *  recorded on searchPayload.errors as an array of {url, status, error} so the caller can warn the user.
    */
    searchComplex: async function(searchPayload, blast=true){
      // console.log("searchPayload",searchPayload)
        let returnUrls = useConfigStore().returnUrls

        let urlTemplate = searchPayload.url

        // console.log("######################################")
        // console.log("url ", urlTemplate)

        if (!Array.isArray(urlTemplate)){
            urlTemplate=[urlTemplate]
        }


        // if we're in lc authortities mode then check if we are doing a keyword search
        // searchtype=keyword

        if (searchPayload.processor == 'lcAuthorities'){
          for (let idx in urlTemplate){
            if (urlTemplate[idx].includes('q=?')){
              urlTemplate[idx] = urlTemplate[idx].replace('q=?','q=')+'&searchtype=keyword'
            }
          }
        }

        let results = []
        searchPayload.errors = []
        for (let url of urlTemplate) {
            // kind of hack, change to the public endpoint if we are in dev or public mode
            if (returnUrls.dev || returnUrls.publicEndpoints){
              url = url.replace('http://preprod.id.','https://id.')
              url = url.replace('https://preprod-8230.id.loc.gov','https://id.loc.gov')
              url = url.replace('https://test-8080.id.lctl.gov','https://id.loc.gov')
              url = url.replace('https://preprod-8080.id.loc.gov','https://id.loc.gov')
              url = url.replace('https://preprod-8288.id.loc.gov','https://id.loc.gov')
            } else { // if it's not dev or public make sure we're using 8080
              url = url.replace('https://id.loc.gov', 'https://preprod-8080.id.loc.gov')
            }

            if (usePreferenceStore().returnValue('--b-edit-complex-include-usage')){
              url = url + "&usage=true"
            }

            if (blast){
              url = url + "&blastdacache=" + Date.now()
            }

            // url = url + "&sortfield=label"

            // don't allow a ? in the keyword if it is already marked as keyword search
            if (url.includes('searchtype=keyword') && url.includes('q=?')){
              url = url.replace('q=?','q=')
            }

            // if it ends with a ? then convert it to a keyword search
            if (searchPayload.searchValue  && searchPayload.searchValue.endsWith('?')){
              // remove last ? from searchPayload.searchValue and replace the searchtype
              searchPayload.searchValue = searchPayload.searchValue.replace(/\?$/,'')
              url = url.replace('searchtype=left','searchtype=keyword')
              url = url.replace('searchtype=<TYPE>','searchtype=keyword')
            }

            let httpStatus = {}
            let r = await this.fetchSimpleLookup(url, false, searchPayload.signal, httpStatus)
            // the backend answered with an error (400/500 etc.) or the request failed outright, note it so the UI can warn the user
            if (httpStatus.ok === false && httpStatus.code != 404){
              searchPayload.errors.push({url: url, status: httpStatus.code || null, error: httpStatus.error || null})
            }
            if (!r){ r = {} }

            //Config only allows 25 results, this will add something to the results
            // to let the user know there are more names.
            let overflow = 0
            if (r.hits && r.hits.length < r.count){
              // It looks like the count is 1 more than the number of hits, why?
              overflow = (r.count - r.hits.length)
            }

            if (r.hits && searchPayload.processor == 'lcAuthorities'){
                // process the results as a LC suggest service
                // console.log("URL",url)
                // console.log("r",r)
                for (let hit of r.hits){
                  let countSubj = Object.keys(hit).includes("subject-of") ? hit["subject-of"] : 0
                  let countName = Object.keys(hit).includes("contributions") ? hit["contributions"] : 0

                  let hitAdd = {
                    collections: hit.more.collections ? hit.more.collections : [],
                    label: hit.aLabel,
                    vlabel: hit.vLabel,
                    suggestLabel: hit.suggestLabel,
                    uri: hit.uri,
                    literal:false,
                    depreciated: false,
                    extra: hit.more,
                    total: r.count,
                    undifferentiated: false,
                    subdivision: searchPayload.subdivision ? true : false,
                    count: countSubj + countName
                  }

                  if (hitAdd.label=='' && hitAdd.suggestLabel.includes('DEPRECATED')){
                    hitAdd.label  = hitAdd.suggestLabel.split('(DEPRECATED')[0] + ' DEPRECATED'
                    hitAdd.depreciated = true
                  }
                  if (hit.more && hit.more.undifferentiated && hit.more.undifferentiated == 'Name not-unique'){
                    hitAdd.undifferentiated = true
                  }

                  results.push(hitAdd)
                }
            } else if (r.hits && searchPayload.processor == 'wikidataAPI'){
              for (let hit of r.search){
                results.push({
                  label: hit.label,
                  uri: hit.concepturi,
                  literal:false,
                  extra: ''
                })
              }
            }
        }

        // always add in the literal they searched for at the end
        // if it is not a hub or work

        if (!searchPayload.url[0].includes('/works/') && !searchPayload.url[0].includes('/hubs/')){
          results.push({
            label: searchPayload.searchValue,
            uri: null,
            literal:true,
            extra: ''
          })
        }

        // console.log(results,"<results")
        return results

    },




    /**
    * What is returned from the context request
    * @typedef {contextResult} contextResult
    * @property {boolean} contextValue - xxxxxxxxx
    * @property {array} source - xxxxxxxxx
    * @property {string} type - xxxxxxxxx
    * @property {string} typeFull - xxxxxxxxx
    * @property {string} aap - xxxxxxxxx
    * @property {array} variant - xxxxxxxxx
    * @property {string} uri - xxxxxxxxx
    * @property {string} title - xxxxxxxxx
    * @property {array} contributor - xxxxxxxxx
    * @property {string} date - xxxxxxxxx
    * @property {string} genreForm - xxxxxxxxx
    * @property {object} nodeMap - xxxxxxxxx
    */

    /**
    * Kicks off the main process to return details about a URI, this is used in the
    * complex lookup modal
    * @param {string} uri - The URI to use, probably a id.loc.gov link
    * @return {array} - An array of {@link contextResult} results
    */
    returnContext: async function(uri){
      let returnUrls = useConfigStore().returnUrls
      let results
      let d
      try {
        d = await this.fetchContextData(uri)
        d.uri = uri
      } catch {
        return false
      }

      if (d && uri.includes('resources/works/') || uri.includes('resources/hubs/')){
        results = await this.extractContextDataWorksHubs(d)
      }else if (d){
        results =  this.extractContextData(d)
      }

      return results
    },

    /**
    * Talks to the server, a lot of ID logic
    * @param {string} uri  - The URI to use, probably a id.loc.gov link
    * @return {object} - the data response
    */
    fetchContextData: async function(uri){
          let returnUrls = useConfigStore().returnUrls

          if ((uri.startsWith('http://id.loc.gov') || uri.startsWith('https://id.loc.gov')) && uri.match(/(authorities|vocabularies)/)) {
            var jsonuri = uri + '.madsrdf_raw.jsonld';




          }else if (uri.includes('resources/works/') || uri.includes('resources/hubs/')){

            jsonuri = uri + '.bibframe.json';

          }else if (uri.includes('http://www.wikidata.org/entity/')){
            jsonuri = uri.replace('http://www.wikidata.org/entity/','https://www.wikidata.org/wiki/Special:EntityData/')
            jsonuri = jsonuri + '.json';
          } else {
            jsonuri = uri + '.jsonld';
          }



          //if we are in production use preprod
          // if (returnUrls.env == 'production' && jsonuri.includes("authorities/names")){
          if (returnUrls.env == 'production'){
            jsonuri = jsonuri.replace('http://id.', 'https://preprod-8080.id.')
            jsonuri = jsonuri.replace('https://id.', 'https://preprod-8080.id.')
          }

          // rewrite the url to the config if we are using staging
          if (returnUrls.env == 'staging' && !returnUrls.dev){
            let stageUrlPrefix = returnUrls.id.split('loc.gov/')[0]


            // console.log('stageUrlPrefix',stageUrlPrefix)

            jsonuri = jsonuri.replace('http://id.', stageUrlPrefix)
            jsonuri = jsonuri.replace('https://id.', stageUrlPrefix)
          }
          // console.log(jsonuri)
          // console.log(returnUrls)



          // unless we are in a dev or public mode

          if (returnUrls.dev || returnUrls.publicEndpoints){
            jsonuri = jsonuri.replace('http://preprod.id.','https://id.')
            jsonuri = jsonuri.replace('https://preprod-8230.id.loc.gov','https://id.loc.gov')
            jsonuri = jsonuri.replace('https://test-8080.id.lctl.gov','https://id.loc.gov')
            jsonuri = jsonuri.replace('https://preprod-8080.id.loc.gov','https://id.loc.gov')
            jsonuri = jsonuri.replace('https://preprod-8288.id.loc.gov','https://id.loc.gov')
          }



          if (jsonuri.includes('gpo_') && jsonuri.includes('preprod') ){
            jsonuri = jsonuri.replace('8080','8295')
            jsonuri = jsonuri.replace('8230','8295')
            jsonuri = jsonuri.replace('https://id.','https://preprod-8295.id.')
          }


          jsonuri = jsonuri.replace('http://','https://')

          // let data2 = [  { "@id": "_:b600iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Source" ], "http://www.loc.gov/mads/rdf/v1#citationSource": [ { "@value": "Hatěntir patmwatskʻner, 1963:" } ], "http://www.loc.gov/mads/rdf/v1#citationNote": [ { "@value": "title page (Markʻ Tʻuēyn)" } ], "http://www.loc.gov/mads/rdf/v1#citationStatus": [ { "@value": "found" } ] },  { "@id": "_:b399iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b626iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://id.loc.gov/ontologies/RecordInfo#RecordInfo" ], "http://id.loc.gov/ontologies/RecordInfo#recordChangeDate": [ { "@type": "http://www.w3.org/2001/XMLSchema#dateTime",
          //   "@value": "1979-04-18T00:00:00" } ], "http://id.loc.gov/ontologies/RecordInfo#recordStatus": [ { "@type": "http://www.w3.org/2001/XMLSchema#string",
          //   "@value": "new" } ], "http://id.loc.gov/ontologies/RecordInfo#recordContentSource": [ { "@id": "http://id.loc.gov/vocabulary/organizations/dlc" } ], "http://id.loc.gov/ontologies/RecordInfo#languageOfCataloging": [ { "@id": "http://id.loc.gov/vocabulary/iso639-2/eng" } ] },  { "@id": "_:b259iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b264iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Touain, Mark, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b270iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b273iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTouain, Mark,$d1835-1910" } ] },  { "@id": "_:b424iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "تواين، مارک" } ] },  { "@id": "_:b509iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Authority" ], "http://www.loc.gov/mads/rdf/v1#authoritativeLabel": [ { "@value": "Conte, Louis de, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b515iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b518iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ] },  { "@id": "_:b75iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.w3.org/2004/02/skos/core#Concept" ], "http://www.w3.org/2000/01/rdf-schema#label": [ { "@value": "(lcsh) Wit and humor" } ] },  { "@id": "_:b452iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b463iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "T'ŭwein, Mak'ŭ," } ] },  { "@id": "_:b116iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b180iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Touen, Makū, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b186iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b189iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTouen, Makū,$d1835-1910" } ] },  { "@id": "_:b67iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.w3.org/2004/02/skos/core#Concept" ], "http://www.w3.org/2000/01/rdf-schema#label": [ { "@value": "(lcgft) Literature" } ] },  { "@id": "_:b348iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Hebr",
          //   "@value": "טווען, מארק, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b354iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b357iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Hebr",
          //   "@value": "4001 $aטווען, מארק,$d1835-1910" } ] },  { "@id": "_:b245iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b102iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b390iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Tuvāyn, Mārk, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b396iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b399iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTuvāyn, Mārk,$d1835-1910" } ] },  { "@id": "_:b608iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Source" ], "http://www.loc.gov/mads/rdf/v1#citationSource": [ { "@value": "OCLC, May 13, 2024:" } ], "http://www.loc.gov/mads/rdf/v1#citationNote": [ { "@value": "(access point: Twain, Mark, 1835-1910; usage: 마크 트웨인 = Mak'u T'ŭwein)" } ], "http://www.loc.gov/mads/rdf/v1#citationStatus": [ { "@value": "found" } ] },  { "@id": "_:b242iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Make Teviin," } ] },  { "@id": "_:b256iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Твен, Марк," } ] },  { "@id": "_:b485iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Authority" ], "http://www.loc.gov/mads/rdf/v1#authoritativeLabel": [ { "@value": "Clemens, Samuel Langhorne, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b491iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b494iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ] },  { "@id": "http://id.loc.gov/rwo/agents/n79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#RWO", "http://id.loc.gov/ontologies/bibframe/Person", "http://xmlns.com/foaf/0.1/Person" ], "http://www.w3.org/2000/01/rdf-schema#label": [ { "@value": "Twain, Mark, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#birthDate": [ { "@type": "http://id.loc.gov/datatypes/edtf/EDTF",
          //   "@value": "1835-11-30" } ], "http://www.loc.gov/mads/rdf/v1#deathDate": [ { "@type": "http://id.loc.gov/datatypes/edtf/EDTF",
          //   "@value": "1910-04-21" } ], "http://www.loc.gov/mads/rdf/v1#entityDescriptor": [ { "@id": "_:b54iddOtlocdOtgovauthoritiesnamesn79021164" } ], "http://www.loc.gov/mads/rdf/v1#birthPlace": [ { "@id": "_:b58iddOtlocdOtgovauthoritiesnamesn79021164" } ], "http://www.loc.gov/mads/rdf/v1#associatedLocale": [ { "@id": "_:b62iddOtlocdOtgovauthoritiesnamesn79021164" } ], "http://www.loc.gov/mads/rdf/v1#fieldOfActivity": [ { "@id": "_:b67iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b71iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b75iddOtlocdOtgovauthoritiesnamesn79021164" } ], "http://www.loc.gov/mads/rdf/v1#occupation": [ { "@id": "_:b79iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b83iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b87iddOtlocdOtgovauthoritiesnamesn79021164" } ], "http://www.loc.gov/mads/rdf/v1#associatedLanguage": [ { "@id": "http://id.loc.gov/vocabulary/languages/eng" } ], "http://www.loc.gov/mads/rdf/v1#isIdentifiedByAuthority": [ { "@id": "http://id.loc.gov/authorities/names/n79021164" } ] },  { "@id": "_:b203iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b189iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b270iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Touain, Mark," } ] },  { "@id": "_:b371iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b231iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b477iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "트웨인, 마크," } ] },  { "@id": "_:b158iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b382iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "馬克吐温," } ] },  { "@id": "_:b404iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Tvāyn, Mārk, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b410iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b413iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTvāyn, Mārk,$d1835-1910" } ] },  { "@id": "_:b163iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Tven, M. (Mark), 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b169iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b172iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b175iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTven, M.$q(Mark),$d1835-1910" } ] },  { "@id": "_:b169iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Tven, M." } ] },  { "@id": "_:b410iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Tvāyn, Mārk," } ] },  { "@id": "_:b385iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b429iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Tivāyn, Mārk, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b435iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b438iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTivāyn, Mārk,$d1835-1910" } ] },  { "@id": "_:b71iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.w3.org/2004/02/skos/core#Concept" ], "http://www.w3.org/2000/01/rdf-schema#label": [ { "@value": "(lcgft) Humor" } ] },  { "@id": "_:b466iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b222iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Tuwen, Make, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b228iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b231iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTuwen, Make,$d1835-1910" } ] },  { "@id": "_:b449iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Tʻuēyn, Markʻ," } ] },  { "@id": "_:b471iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Hang",
          //   "@value": "트웨인, 마크, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b477iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b480iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Hang",
          //   "@value": "4001 $a트웨인, 마크,$d1835-1910" } ] },  { "@id": "_:b306iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Hebr",
          //   "@value": "טוויין, מרק, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b312iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b315iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Hebr",
          //   "@value": "4001 $aטוויין, מרק,$d1835-1910" } ] },  { "@id": "_:b413iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b93iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Tvėn, Mark, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b99iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b102iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTvėn, Mark,$d1835-1910" } ] },  { "@id": "_:b287iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b634iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://id.loc.gov/ontologies/RecordInfo#RecordInfo" ], "http://id.loc.gov/ontologies/RecordInfo#recordChangeDate": [ { "@type": "http://www.w3.org/2001/XMLSchema#dateTime",
          //   "@value": "2024-05-14T08:11:48" } ], "http://id.loc.gov/ontologies/RecordInfo#recordStatus": [ { "@type": "http://www.w3.org/2001/XMLSchema#string",
          //   "@value": "revised" } ], "http://id.loc.gov/ontologies/RecordInfo#recordContentSource": [ { "@id": "http://id.loc.gov/vocabulary/organizations/hu" } ], "http://id.loc.gov/ontologies/RecordInfo#languageOfCataloging": [ { "@id": "http://id.loc.gov/vocabulary/iso639-2/eng" } ] },  { "@id": "_:b172iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "(Mark)," } ] },  { "@id": "_:b250iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Cyrl",
          //   "@value": "Твен, Марк, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b256iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b259iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Cyrl",
          //   "@value": "4001 $aТвен, Марк,$d1835-1910" } ] },  { "@id": "_:b418iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Arab",
          //   "@value": "تواين، مارک" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b424iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Arab",
          //   "@value": "4001 $aتواين، مارک" } ] },  { "@id": "_:b443iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Tʻuēyn, Markʻ, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b449iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b452iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTʻuēyn, Markʻ,$d1835-1910" } ] },  { "@id": "_:b107iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Tuėĭn, Mark, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b113iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b116iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTuėĭn, Mark,$d1835-1910" } ] },  { "@id": "_:b320iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Hebr",
          //   "@value": "טווין, מארק, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b326iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b329iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Hebr",
          //   "@value": "4001 $aטווין, מארק,$d1835-1910" } ] },  { "@id": "_:b31iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b83iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Occupation" ], "http://www.w3.org/2000/01/rdf-schema#label": [ { "@value": "(lcsh) Lecturers" } ] },  { "@id": "_:b315iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b340iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "טווין, מרק," } ] },  { "@id": "_:b326iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "טווין, מארק," } ] },  { "@id": "_:b334iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Hebr",
          //   "@value": "טווין, מרק, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b340iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b343iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Hebr",
          //   "@value": "4001 $aטווין, מרק,$d1835-1910" } ] },  { "@id": "_:b560iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Source" ], "http://www.loc.gov/mads/rdf/v1#citationSource": [ { "@value": "Przygody Huck'a, 1912:" } ], "http://www.loc.gov/mads/rdf/v1#citationNote": [ { "@value": "t.p. (Marek Twain)" } ], "http://www.loc.gov/mads/rdf/v1#citationStatus": [ { "@value": "found" } ] },  { "@id": "_:b457iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "T'ŭwein, Mak'ŭ, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b463iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b466iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aT'ŭwein, Mak'ŭ,$d1835-1910" } ] },  { "@id": "_:b144iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b58iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Geographic" ], "http://www.w3.org/2000/01/rdf-schema#label": [ { "@value": "Florida (Mo.)" } ] },  { "@id": "_:b141iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Twayn, Mārk," } ] },  { "@id": "_:b592iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Source" ], "http://www.loc.gov/mads/rdf/v1#citationSource": [ { "@value": "Mājarāhā-yi Hākil Birī Fīn, 1967:" } ], "http://www.loc.gov/mads/rdf/v1#citationNote": [ { "@value": "t.p. (مارک تواين = Mārk Tuvāyn) t.p. verso (Mark Twain [in rom.])" } ], "http://www.loc.gov/mads/rdf/v1#citationStatus": [ { "@value": "found" } ] },  { "@id": "http://id.loc.gov/authorities/names/n79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Authority" ], "http://www.loc.gov/mads/rdf/v1#authoritativeLabel": [ { "@value": "Twain, Mark, 1835-1910" }, { "@language": "zxx-Hebr",
          //   "@value": "טוויין, מארק, 1835-1910" }, { "@language": "zxx-Hani",
          //   "@value": "馬克吐温, 1835-1910" }, { "@language": "zxx-Hang",
          //   "@value": "트웨인, 마크, 1835-1910" }, { "@language": "zxx-Arab",
          //   "@value": "تواين، مارک" }, { "@language": "zxx-Cyrl",
          //   "@value": "Твен, Марк, 1835-1910" } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Hebr",
          //   "@value": "4001 $aטוויין, מארק,$d1835-1910" }, { "@language": "zxx-Hani",
          //   "@value": "4001 $a馬克吐温,$d1835-1910" }, { "@language": "zxx-Hang",
          //   "@value": "4001 $a트웨인, 마크,$d1835-1910" }, { "@language": "zxx-Arab",
          //   "@value": "4001 $aتواين، مارک" }, { "@language": "zxx-Cyrl",
          //   "@value": "4001 $aТвен, Марк,$d1835-1910" }, { "@value": "1001 $aTwain, Mark,$d1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b28iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b31iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://www.loc.gov/mads/rdf/v1#classification": [ { "@id": "_:b36iddOtlocdOtgovauthoritiesnamesn79021164" } ], "http://www.loc.gov/mads/rdf/v1#isMemberOfMADSCollection": [ { "@id": "http://id.loc.gov/authorities/names/collection_NamesAuthorizedHeadings" }, { "@id": "http://id.loc.gov/authorities/names/collection_LCNAF" } ], "http://www.loc.gov/mads/rdf/v1#isMemberOfMADSScheme": [ { "@id": "http://id.loc.gov/authorities/names" } ], "http://www.loc.gov/mads/rdf/v1#identifiesRWO": [ { "@id": "http://id.loc.gov/rwo/agents/n79021164" } ], "http://www.loc.gov/mads/rdf/v1#hasVariant": [ { "@id": "_:b93iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b107iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b121iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b135iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b149iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b163iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b180iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b194iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b208iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b222iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b236iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b250iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b264iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b278iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b292iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b306iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b320iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b334iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b348iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b362iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b376iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b390iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b404iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b418iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b429iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b443iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b457iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b471iddOtlocdOtgovauthoritiesnamesn79021164" } ], "http://www.loc.gov/mads/rdf/v1#see": [ { "@id": "_:b485iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b497iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b509iddOtlocdOtgovauthoritiesnamesn79021164" } ], "http://www.loc.gov/mads/rdf/v1#hasExactExternalAuthority": [ { "@id": "http://viaf.org/viaf/sourceID/LC%7Cn++79021164#skos:Concept" } ], "http://www.loc.gov/mads/rdf/v1#hasSource": [ { "@id": "_:b522iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b530iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b536iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b544iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b552iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b560iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b568iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b576iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b584iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b592iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b600iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b608iddOtlocdOtgovauthoritiesnamesn79021164" } ], "http://www.loc.gov/mads/rdf/v1#editorialNote": [ { "@value": "[Machine-derived non-Latin script reference project.]" }, { "@value": "[Non-Latin script references not evaluated.]" }, { "@value": "[Pseudonym not established: Jean François Alden]" } ], "http://id.loc.gov/vocabulary/identifiers/lccn": [ { "@value": "n 79021164" } ], "http://id.loc.gov/vocabulary/identifiers/local": [ { "@value": "(OCoLC)oca00254964" } ], "http://www.loc.gov/mads/rdf/v1#adminMetadata": [ { "@id": "_:b626iddOtlocdOtgovauthoritiesnamesn79021164" }, { "@id": "_:b634iddOtlocdOtgovauthoritiesnamesn79021164" } ] },  { "@id": "_:b208iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Make Tuwen, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b214iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b217iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4000 $aMake Tuwen,$d1835-1910" } ] },  { "@id": "_:b228iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Tuwen, Make," } ] },  { "@id": "_:b301iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b236iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Make Teviin, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b242iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b245iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4000 $aMake Teviin,$d1835-1910" } ] },  { "@id": "_:b396iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Tuvāyn, Mārk," } ] },  { "@id": "_:b506iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b544iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Source" ], "http://www.loc.gov/mads/rdf/v1#citationSource": [ { "@value": "DAB, 1930" } ], "http://www.loc.gov/mads/rdf/v1#citationNote": [ { "@value": "(Clemens, Samuel Langhorne, 1835-1910; better known under pseud. Mark Twain; also used name Quintus Curtius Snodgrass)" } ], "http://www.loc.gov/mads/rdf/v1#citationStatus": [ { "@value": "found" } ] },  { "@id": "_:b343iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b584iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Source" ], "http://www.loc.gov/mads/rdf/v1#citationSource": [ { "@value": "Vasilopoulo kai zētianopoulo, 1953:" } ], "http://www.loc.gov/mads/rdf/v1#citationNote": [ { "@value": "t.p. (Mark Touain)" } ], "http://www.loc.gov/mads/rdf/v1#citationStatus": [ { "@value": "found" } ] },  { "@id": "_:b87iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Occupation" ], "http://www.w3.org/2000/01/rdf-schema#label": [ { "@value": "(lcsh) Humorists" } ] },  { "@id": "_:b354iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "טווען, מארק," } ] },  { "@id": "_:b149iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Tʻu-wen, Ma-kʻo, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b155iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b158iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTʻu-wen, Ma-kʻo,$d1835-1910" } ] },  { "@id": "_:b518iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b576iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Source" ], "http://www.loc.gov/mads/rdf/v1#citationSource": [ { "@value": "Wikipedia, Oct. 18, 2011" } ], "http://www.loc.gov/mads/rdf/v1#citationNote": [ { "@value": "(b. November 30, 1835 in Florida, Missouri; grew up in Hannibal, Missouri; d. April 21, 1910 in Redding, Connecticut; a writer and lecturer; wrote in genres of fiction, historical fiction, children's literature, non-fiction, travel literature, satire, essay, philosophical literature, social commentary, literary criticism)" } ], "http://www.loc.gov/mads/rdf/v1#citationStatus": [ { "@value": "found" } ] },  { "@id": "_:b368iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "טוין, מרק," } ] },  { "@id": "_:b36iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://id.loc.gov/ontologies/lcc#ClassNumber" ], "http://www.loc.gov/mads/rdf/v1#code": [ { "@value": "PS1300-PS1348" } ], "http://id.loc.gov/ontologies/bibframe/assigner": [ { "@id": "http://id.loc.gov/vocabulary/organizations/dlc" } ] },  { "@id": "_:b62iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Geographic" ], "http://www.loc.gov/mads/rdf/v1#isMemberOfMADSScheme": [ { "@id": "http://id.loc.gov/authorities/names" } ], "http://www.w3.org/2000/01/rdf-schema#label": [ { "@value": "Redding (Conn.)" } ] },  { "@id": "_:b217iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b362iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Hebr",
          //   "@value": "טוין, מרק, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b368iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b371iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Hebr",
          //   "@value": "4001 $aטוין, מרק,$d1835-1910" } ] },  { "@id": "_:b99iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Tvėn, Mark," } ] },  { "@id": "_:b376iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Hani",
          //   "@value": "馬克吐温, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b382iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b385iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Hani",
          //   "@value": "4001 $a馬克吐温,$d1835-1910" } ] },  { "@id": "_:b515iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Conte, Louis de," } ] },  { "@id": "_:b357iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b278iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Hebr",
          //   "@value": "טבןַ, מרק, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b284iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b287iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Hebr",
          //   "@value": "4001 $aטבןַ, מרק,$d1835-1910" } ] },  { "@id": "_:b494iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b522iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Source" ], "http://www.loc.gov/mads/rdf/v1#citationSource": [ { "@value": "Geviksman, V. A. Print︠s︡ i nishchiĭ, 1984:" } ], "http://www.loc.gov/mads/rdf/v1#citationNote": [ { "@value": "t.p. (M. Tvena)" } ], "http://www.loc.gov/mads/rdf/v1#citationStatus": [ { "@value": "found" } ] },  { "@id": "_:b214iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Make Tuwen," } ] },  { "@id": "_:b200iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Twain, Marek," } ] },  { "@id": "_:b186iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Touen, Makū," } ] },  { "@id": "_:b273iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b292iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Hebr",
          //   "@value": "טוויין, מארק, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b298iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b301iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Hebr",
          //   "@value": "4001 $aטוויין, מארק,$d1835-1910" } ] },  { "@id": "_:b329iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b530iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Source" ], "http://www.loc.gov/mads/rdf/v1#citationSource": [ { "@value": "Makū Touen tanpenshū, 1961." } ], "http://www.loc.gov/mads/rdf/v1#citationStatus": [ { "@value": "found" } ] },  { "@id": "_:b121iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Tuwayn, Mārk, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b127iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b130iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTuwayn, Mārk,$d1835-1910" } ] },  { "@id": "_:b491iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Clemens, Samuel Langhorne," } ] },  { "@id": "_:b194iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Twain, Marek, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b200iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b203iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTwain, Marek,$d1835-1910" } ] },  { "@id": "_:b130iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b127iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Tuwayn, Mārk," } ] },  { "@id": "_:b135iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Variant" ], "http://www.loc.gov/mads/rdf/v1#variantLabel": [ { "@language": "zxx-Latn",
          //   "@value": "Twayn, Mārk, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b141iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b144iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ], "http://id.loc.gov/ontologies/bflc/marcKey": [ { "@language": "zxx-Latn",
          //   "@value": "4001 $aTwayn, Mārk,$d1835-1910" } ] },  { "@id": "_:b175iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b284iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "טבןַ, מרק," } ] },  { "@id": "_:b503iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Snodgrass, Quintus Curtius," } ] },  { "@id": "_:b113iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Tuėĭn, Mark," } ] },  { "@id": "_:b536iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Source" ], "http://www.loc.gov/mads/rdf/v1#citationSource": [ { "@value": "Personal recollections of Joan of Arc, 1923:" } ], "http://www.loc.gov/mads/rdf/v1#citationNote": [ { "@value": "v. 1-2, t.p. (the Sieur Louis de Conte; Jean François Alden) spine (Mark Twain)" } ], "http://www.loc.gov/mads/rdf/v1#citationStatus": [ { "@value": "found" } ] },  { "@id": "_:b298iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "טוויין, מארק," } ] },  { "@id": "_:b79iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Occupation" ], "http://www.w3.org/2000/01/rdf-schema#label": [ { "@value": "(lcsh) Authors" } ] },  { "@id": "_:b155iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Tʻu-wen, Ma-kʻo," } ] },  { "@id": "_:b552iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Source" ], "http://www.loc.gov/mads/rdf/v1#citationSource": [ { "@value": "Mark Twain's personal recollections of Joan of Arc, 1997:" } ], "http://www.loc.gov/mads/rdf/v1#citationNote": [ { "@value": "CIP t.p. (Sieur Louis de Conte) p. vii (Sieur Louis de Conte shared ... initials with Samuel L. Clemens)" } ], "http://www.loc.gov/mads/rdf/v1#citationStatus": [ { "@value": "found" } ] },  { "@id": "_:b312iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "טוויין, מרק," } ] },  { "@id": "_:b438iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b480iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#DateNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "1835-1910" } ] },  { "@id": "_:b497iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#PersonalName", "http://www.loc.gov/mads/rdf/v1#Authority" ], "http://www.loc.gov/mads/rdf/v1#authoritativeLabel": [ { "@value": "Snodgrass, Quintus Curtius, 1835-1910" } ], "http://www.loc.gov/mads/rdf/v1#elementList": [ { "@list": [{"@id": "_:b503iddOtlocdOtgovauthoritiesnamesn79021164"}, {"@id": "_:b506iddOtlocdOtgovauthoritiesnamesn79021164"} ] } ] },  { "@id": "_:b435iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Tivāyn, Mārk," } ] },  { "@id": "_:b568iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#Source" ], "http://www.loc.gov/mads/rdf/v1#citationSource": [ { "@value": "Alda-bar ȯnggelegsen erin caġ, 1985:" } ], "http://www.loc.gov/mads/rdf/v1#citationNote": [ { "@value": "v. 1, t.p. (Make Teveiin) colophon (Make Tuwen)" } ], "http://www.loc.gov/mads/rdf/v1#citationStatus": [ { "@value": "found" } ] },  { "@id": "_:b28iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.loc.gov/mads/rdf/v1#FullNameElement" ], "http://www.loc.gov/mads/rdf/v1#elementValue": [ { "@value": "Twain, Mark," } ] },  { "@id": "_:b54iddOtlocdOtgovauthoritiesnamesn79021164", "@type": [ "http://www.w3.org/2004/02/skos/core#Concept" ], "http://www.w3.org/2000/01/rdf-schema#label": [ { "@value": "Americans" } ] } ]

          // data2.uri = "http://id.loc.gov/authorities/names/n79021164"

          // return data2
          try{
            let response = await fetch(jsonuri);
            let data =  await response.json()
            return  data;

          }catch(err){
            console.error(err);

            // Handle errors here
          }


    },


    /**
    * Extract data from the data for hubs
    * @param {object} data - The URI to use, probably a id.loc.gov link
    * @return {array} - An array of {@link contextResult} results
    */
    extractContextDataWorksHubs: async function(data){
      let returnUrls = useConfigStore().returnUrls


      var results = { contextValue: true, source: [], type: null, typeFull: null, aap:null, variant : [], uri: data.uri, title: null, contributor:[], date:null, genreForm: null, nodeMap:{}, marcKey: null};

      if (data.uri.includes('/works/')){
        results.type = 'Work'
        results.typeFull='http://id.loc.gov/ontologies/bibframe/Work'
      }else{
        results.type = 'Hub'
        results.typeFull='http://id.loc.gov/ontologies/bibframe/Hub'
      }




      // let nodeLookup = {}

      // for (let key in data){

      // }


      let instances = []

      // grab the title
      for (let val of data){

        if (val['@id']){
          if (val['@id'] == data.uri){
            // this is the main graph

            for (let k in val){
              //add the marcKey to the nodeMap, so nothing needs to happen downstream //here
              if (k == 'http://id.loc.gov/ontologies/bflc/marcKey'){
                results.nodeMap["marcKey"] = [val[k][0]['@value']]
                results.marcKey = [val[k][0]['@value']]
              }
              //find the title
              if (k == 'http://www.w3.org/2000/01/rdf-schema#label'){
                results.title = val[k][0]['@value']
              }

              if (k == 'http://id.loc.gov/ontologies/bflc/aap'){
                results.aap = val[k][0]['@value']
              }



              if (k == 'http://id.loc.gov/ontologies/bibframe/hasInstance'){
                let counter = 1
                for (let i of val['http://id.loc.gov/ontologies/bibframe/hasInstance']){
                  if (counter>4){
                    break
                  }
                  counter++

                  let url = i['@id']

                  if (url.includes('gpo_')  ){
                    url = url.replace('https://id.','https://preprod-8295.id.')
                    url = url.replace('http://id.','http://preprod-8295.id.')
                  }

                  if (url.includes('/instances/') || url.includes('/works/') || url.includes('/hubs/')){
                    if (returnUrls.env === 'production'){
                      url = url.replace('https://id.','https://preprod-8080.id.')
                      url = url.replace('http://id.','http://preprod-8080.id.')
                    }
                  }

                  if (returnUrls.dev || returnUrls.publicEndpoints){
                    url = url.replace('http://preprod.id.','https://id.')
                    url = url.replace('https://preprod-8230.id.loc.gov','https://id.loc.gov')
                    url = url.replace('https://test-8080.id.lctl.gov','https://id.loc.gov')
                    url = url.replace('https://preprod-8080.id.loc.gov','https://id.loc.gov')
                    url = url.replace('http://preprod-8080.id.loc.gov','https://id.loc.gov')
                    url = url.replace('https://preprod-8288.id.loc.gov','https://id.loc.gov')
                  }

                  let response = await fetch(url.replace('http://','https://')+'.nt');
                  let text  = await response.text()

                  let instanceText = ""
                  for (let line of text.split('\n')){


                    if (line.includes(`<${i["@id"]}> <http://www.w3.org/2000/01/rdf-schema#label>`)){
                      let t = line.split('>')[2]
                      t= t.split('@')[0]
                      t = t.replaceAll('"','')
                      t= t.replace(' .','')
                      instanceText = instanceText + t
                    }
                    if (line.includes(`<${i["@id"]}> <http://id.loc.gov/ontologies/bibframe/provisionActivityStatement>`)){
                      let t = line.split('>')[2]
                      t= t.split('@')[0]
                      t = t.replaceAll('"','')
                      t= t.replace(' .','')
                      instanceText = instanceText + t
                    }



                  }
                  instances.push(instanceText)



                  // https://id.loc.gov/resources/instances/18109312.nt

                }


              }




            }

          }


          // subjects
          if (val['http://www.loc.gov/mads/rdf/v1#isMemberOfMADSScheme']){

            if (!results.nodeMap['Subjects']){
              results.nodeMap['Subjects'] = []
            }

            if (val['http://www.loc.gov/mads/rdf/v1#authoritativeLabel']){
              results.nodeMap['Subjects'].push(val['http://www.loc.gov/mads/rdf/v1#authoritativeLabel'][0]['@value'])
            }


          }



        }

      }


      if (!results.title){
        results.title = results.aap
      }


      if (instances.length>0){
        results.nodeMap['Instances'] = instances
      }



      return results
    },

    /**
    * Extract data from the data not hubs
    * @param {object} data - The URI to use, probably a id.loc.gov link
    * @return {array} - An array of {@link contextResult} results
    */
    extractContextData: function(data){
      data.uri = data.uri.replace("https://preprod-8080.", "http://id.loc.gov/")

          var results = {
            contextValue: true,
            source: [],
            type: null,
            typeFull: null,
            variant : [],
            uri: data.uri,
            title: [],
            marcKey: [],
            contributor:[],
            date:null,
            genreForm: null,
            nodeMap:{},
          };
          if (data.uri.includes('wikidata.org')){
            if (data.entities){
              let qid = Object.keys(data.entities)[0]

              if (data.entities[qid].labels.en){
                results.title = data.entities[qid].labels.en.value
              }

              if (data.entities[qid].descriptions.en){
                results.nodeMap['Description'] = [data.entities[qid].descriptions.en.value]
              }

              if (data.entities[qid].aliases.en){
                data.entities[qid].aliases.en.forEach((v)=>{
                  results.variant.push(v.value)
                })
              }

              // just hardcode it for now
              results.type = 'http://www.loc.gov/mads/rdf/v1#PersonalName'
              results.typeFull = 'http://www.loc.gov/mads/rdf/v1#PersonalName'

              // get the P31 instanceOf
              if (data.entities[qid].claims.P31){


                if (data.entities[qid].claims.P31[0].mainsnak){
                  if (data.entities[qid].claims.P31[0].mainsnak.datavalue){
                    if (data.entities[qid].claims.P31[0].mainsnak.datavalue.value){

                      results.type = this.rdfType(data.entities[qid].claims.P31[0].mainsnak.datavalue.value.id)
                    }
                  }
                }
              }
            }
          } else if (
              data.uri.includes('id.loc.gov/resources/works/')
              || data.uri.includes('id.loc.gov/resources/instances/')
              || data.uri.includes('id.loc.gov/resources/hubs/')
          ){
            let uriIdPart = data.uri.split('/').slice(-1)[0]

            //find the right graph
            for (let g of data){
              if (
                    g
                    && g['@id']
                    && (
                      g['@id'].endsWith(`/works/${uriIdPart}`)
                      || g['@id'].endsWith(`/instances/${uriIdPart}`)
                      || g['@id'].endsWith(`/hubs/${uriIdPart}`)
                    )
              ){
                if (
                  (g['@id'].endsWith(`/works/${uriIdPart}`) && data.uri.includes('id.loc.gov/resources/works/')) ||
                  (g['@id'].endsWith(`/instances/${uriIdPart}`) && data.uri.includes('id.loc.gov/resources/instances/')) ||
                  (g['@id'].endsWith(`/hubs/${uriIdPart}`) && data.uri.includes('id.loc.gov/resources/hubs/'))
                ){
                  if (g['http://www.w3.org/2000/01/rdf-schema#label'] && g['http://www.w3.org/2000/01/rdf-schema#label'][0]){
                    results.title = g['http://www.w3.org/2000/01/rdf-schema#label'][0]['@value']
                  }else if (g['http://id.loc.gov/ontologies/bflc/aap'] && g['http://id.loc.gov/ontologies/bflc/aap'][0]){
                    results.title = g['http://id.loc.gov/ontologies/bflc/aap'][0]['@value']
                  }

                  if (g['@type'] && g['@type'][0]){
                    results.type = this.rdfType(g['@type'][0])
                    results.typeFull = g['@type'][0]
                  }
                }
              }
            }
            // console.log(uriIdPart)
          }else{
            // if it is in jsonld format
            if (data['@graph']){
              data = data['@graph'];
            }

            var nodeMap = {};

            data.forEach(function(n){
              if (n['http://www.loc.gov/mads/rdf/v1#birthDate']){
                nodeMap['Birth Date'] = n['http://www.loc.gov/mads/rdf/v1#birthDate'].map(function(d){ return d['@value']})
              }
              if (n['http://www.loc.gov/mads/rdf/v1#birthPlace']){
                nodeMap['Birth Place'] = n['http://www.loc.gov/mads/rdf/v1#birthPlace'].map(function(d){ return d['@id']})
              }

              if (n['http://www.loc.gov/mads/rdf/v1#associatedLocale']){
                nodeMap['Associated Locale'] = n['http://www.loc.gov/mads/rdf/v1#associatedLocale'].map(function(d){ return d['@id']})
              }
              if (n['http://www.loc.gov/mads/rdf/v1#fieldOfActivity']){
                nodeMap['Field of Activity'] = n['http://www.loc.gov/mads/rdf/v1#fieldOfActivity'].map(function(d){ return d['@id']})
              }
              if (n['http://www.loc.gov/mads/rdf/v1#gender']){
                nodeMap['Gender'] = n['http://www.loc.gov/mads/rdf/v1#gender'].map(function(d){ return d['@id']})
              }
              if (n['http://www.loc.gov/mads/rdf/v1#occupation']){
                nodeMap['Occupation'] = n['http://www.loc.gov/mads/rdf/v1#occupation'].map(function(d){ return d['@id']})
              }
              if (n['http://www.loc.gov/mads/rdf/v1#associatedLanguage']){
                nodeMap['Associated Language'] = n['http://www.loc.gov/mads/rdf/v1#associatedLanguage'].map(function(d){ return d['@id']})
              }
              if (n['http://www.loc.gov/mads/rdf/v1#deathDate']){
                nodeMap['Death Date'] = n['http://www.loc.gov/mads/rdf/v1#deathDate'].map(function(d){ return d['@value']})
              }
              if (n['http://www.loc.gov/mads/rdf/v1#hasBroaderAuthority']){
                nodeMap['Has Broader Authority'] = n['http://www.loc.gov/mads/rdf/v1#hasBroaderAuthority'].map(function(d){ return d['@id']})
              }
              if (n['http://www.loc.gov/mads/rdf/v1#hasNarrowerAuthority']){
                nodeMap['Has Narrower Authority'] = n['http://www.loc.gov/mads/rdf/v1#hasNarrowerAuthority'].map(function(d){ return d['@id']})
              }
              if (n['http://www.loc.gov/mads/rdf/v1#isMemberOfMADSCollection']){
                nodeMap['MADS Collection'] = n['http://www.loc.gov/mads/rdf/v1#isMemberOfMADSCollection'].map(function(d){ return d['@id']})
              }
              if (n['http://www.loc.gov/mads/rdf/v1#code'] && n['http://www.loc.gov/mads/rdf/v1#code'][0]['@type'] == 'http://id.loc.gov/datatypes/codes/gac') {
                nodeMap['GAC(s)'] = n['http://www.loc.gov/mads/rdf/v1#code'].map(function(d){
                        if (d['@type'] == 'http://id.loc.gov/datatypes/codes/gac') {
                            return d['@value']
                        }
                    })
              }
              if ( n['@type'].includes('http://id.loc.gov/ontologies/lcc#ClassNumber') !== false ){
                if (!nodeMap['LC Classification']){
                  nodeMap['LC Classification'] = []
                }
                if (n['http://www.loc.gov/mads/rdf/v1#code'] && n['http://id.loc.gov/ontologies/bibframe/assigner']){
                  nodeMap['LC Classification'].push(`${n['http://www.loc.gov/mads/rdf/v1#code'][0]['@value']} (${n['http://id.loc.gov/ontologies/bibframe/assigner'][0]['@id'].split('/').pop()})`)
                }else if (n['http://www.loc.gov/mads/rdf/v1#code']){
                  nodeMap['LC Classification'].push(n['http://www.loc.gov/mads/rdf/v1#code'][0]['@value'])
                }
              }
              if (n['http://www.loc.gov/mads/rdf/v1#classification']){
                nodeMap['Classification'] = n['http://www.loc.gov/mads/rdf/v1#classification'].map(function(d){ return d['@value']})
                nodeMap['Classification'] = nodeMap['Classification'].filter((v)=>{(v)})
              }

            })

            // pull out the labels
            data.forEach(function(n){

              // loop through all the possible types of row
              Object.keys(nodeMap).forEach(function(k){
                if (!results.nodeMap[k]) { results.nodeMap[k] = [] }
                // loop through each uri we have for this type
                //console.log(nodeMap[k])
                nodeMap[k].forEach(function(uri){

                  if (k == 'MADS Collection'){
                    if (results.nodeMap[k].indexOf(uri.split('/').slice(-1)[0].replace('collection_',''))==-1){
                      results.nodeMap[k].push(uri.split('/').slice(-1)[0].replace('collection_',''))
                    }
                  }else if (k == 'Classification'){
                    if (nodeMap[k].length>0){
                      results.nodeMap[k]=nodeMap[k]
                    }
                  }else if (k == 'LC Classification'){
                    if (nodeMap[k].length>0){
                      results.nodeMap[k]=nodeMap[k]
                    }

                  } else if (k == 'GAC(s)'){
                    if (nodeMap[k].length>0){
                      results.nodeMap[k]=nodeMap[k]
                    }
                  } else if (k == 'marcKey'){
                    if (nodeMap[k].length>0){
                      results.nodeMap[k]=nodeMap[k]
                    }
                  } else if (n['@id'] && n['@id'] == uri){
                    if (n['http://www.loc.gov/mads/rdf/v1#authoritativeLabel']){
                      n['http://www.loc.gov/mads/rdf/v1#authoritativeLabel'].forEach(function(val){
                        if (val['@value']){
                          results.nodeMap[k].push(val['@value']);
                        }
                      })
                    }else if (n['http://www.w3.org/2000/01/rdf-schema#label']){
                      n['http://www.w3.org/2000/01/rdf-schema#label'].forEach(function(val){
                        if (val['@value']){
                          results.nodeMap[k].push(val['@value']);
                        }
                      })
                    }else{
                      console.log("NO label found for ",n)

                    }

                  }else if (uri.includes('id.loc.gov')){

                    // just add the uri slug if it is a ID uri, we don't want to look up in real time
                    let slug = uri.split('/').slice(-1)[0]
                    if (results.nodeMap[k].indexOf(slug)==-1){
                      results.nodeMap[k].push(slug)
                    }
                  }
                })
              })
            })
            //Make sure to maintain the source order
            let sourceOrder = []
            data.forEach((n) => {
              if (n["http://www.loc.gov/mads/rdf/v1#hasSource"]){
                sourceOrder = n["http://www.loc.gov/mads/rdf/v1#hasSource"].map((source) => source["@id"])
              }
            })

            results.source = sourceOrder
            // populate with the sourceOrder, this will allow .splice() to insert citation in the right place

            data.forEach((n)=>{
              var variant = '';
              var citation = '';
              // var seeAlso = '';
              var title = [];
              var marcKey = [];
              let sourceId = ''

              if (n['http://www.loc.gov/mads/rdf/v1#citation-source']) {
                citation = citation + " Source: " + n['http://www.loc.gov/mads/rdf/v1#citation-source'].map(function (v) { return v['@value'] + ' '; })
                sourceId = n["@id"]
              }
              if (n['http://www.loc.gov/mads/rdf/v1#citation-note']) {
                citation = citation + " Note: " + n['http://www.loc.gov/mads/rdf/v1#citation-note'].map(function (v) { return v['@value'] + ' '; })
                sourceId = n["@id"]
              }
              if (n['http://www.loc.gov/mads/rdf/v1#citation-status']) {
                citation = citation + " Status: " + n['http://www.loc.gov/mads/rdf/v1#citation-status'].map(function (v) { return v['@value'] + ' '; })
                sourceId = n["@id"]
              }
              if (n['http://www.loc.gov/mads/rdf/v1#citationSource']) {
                citation = citation + " Source: " + n['http://www.loc.gov/mads/rdf/v1#citationSource'].map(function (v) { return v['@value'] + ' '; })
                sourceId = n["@id"]
              }
              if (n['http://www.loc.gov/mads/rdf/v1#citationNote']) {
                citation = citation + " Note: " + n['http://www.loc.gov/mads/rdf/v1#citationNote'].map(function (v) { return v['@value'] + ' '; })
                sourceId = n["@id"]
              }
              if (n['http://www.loc.gov/mads/rdf/v1#citationStatus']) {
                citation = citation + " Status: " + n['http://www.loc.gov/mads/rdf/v1#citationStatus'].map(function (v) { return v['@value'] + ' '; })
                sourceId = n["@id"]
              }



              if (n['http://www.loc.gov/mads/rdf/v1#variantLabel']) {
                variant = variant + n['http://www.loc.gov/mads/rdf/v1#variantLabel'].map(function (v) { return v['@value'] + ' '; })
              }

              // if (n['http://www.w3.org/2000/01/rdf-schema#seeAlso']) {
              //   seeAlso = seeAlso + n['http://www.w3.org/2000/01/rdf-schema#seeAlso'].map(function (v) { return v['@value'] + ' '; })
              // }




              if (n['@id'] && n['@id'] == data.uri && n['http://www.loc.gov/mads/rdf/v1#authoritativeLabel']){
                // don't mush them together anymore add them along with their lang value
                // title = title + n['http://www.loc.gov/mads/rdf/v1#authoritativeLabel'].map(function (v) { return v['@value'] + ' '; })
                // console.log(n['http://www.loc.gov/mads/rdf/v1#authoritativeLabel'])
                title = JSON.parse(JSON.stringify(n['http://www.loc.gov/mads/rdf/v1#authoritativeLabel']))
              }
              if (n['@id'] && n['@id'] == data.uri && n['http://id.loc.gov/ontologies/bflc/marcKey']){
                // don't mush them together anymore add them along with their lang value
                // title = title + n['http://www.loc.gov/mads/rdf/v1#authoritativeLabel'].map(function (v) { return v['@value'] + ' '; })
                // console.log(n['http://www.loc.gov/mads/rdf/v1#authoritativeLabel'])
                marcKey = JSON.parse(JSON.stringify(n['http://id.loc.gov/ontologies/bflc/marcKey']))
              }


              if (n['@id'] && n['@id'] == data.uri && n['@type']){
                  n['@type'].forEach((t)=>{
                      if (results.type===null){
                          results.type = this.rdfType(t)
                          results.typeFull = t
                      }
                  })

                  if (n['@type'].includes("http://www.loc.gov/mads/rdf/v1#DeprecatedAuthority")){
                    results.depreciated = true

                  }

              }

              citation = citation.trim()
              variant = variant.trim()

              let sourcePos = sourceOrder.indexOf(sourceId)
              if (citation != ''){
                results.source.splice(sourcePos, 1, citation)
              }

              if (variant != ''){ results.variant.push(variant)}
              if (title && title.length>0){
                results.title = title
              }
              if (marcKey && marcKey.length>0){
                results.marcKey = marcKey
              }



              if (n['@type'] && n['@type'] == 'http://id.loc.gov/ontologies/bibframe/Title'){
                if (n['bibframe:mainTitle']){
                  results.title = n['bibframe:mainTitle']
                }
              }
              if (n['@type'] && (n['@type'] == 'http://id.loc.gov/ontologies/bibframe/Agent' || n['@type'].indexOf('http://id.loc.gov/ontologies/bibframe/Agent') > -1 )){
                if (n['bflc:name00MatchKey']){
                  results.contributor.push(n['bflc:name00MatchKey']);
                }
              }
              if (n['bibframe:creationDate'] && n['bibframe:creationDate']['@value']){
                results.date = n['bibframe:creationDate']['@value'];
              }
              if (n['@type'] && n['@type'] == 'http://id.loc.gov/ontologies/bibframe/GenreForm'){
                if (n['bibframe:mainTitle']){
                  results.genreForm = n['rdf-schema:label'];
                }
              }
            });


          }

          // clean up any empty ones so they don't display
          Object.keys(results.nodeMap).forEach((k)=>{
            if (results.nodeMap[k].length==0){
              delete results.nodeMap[k]
            }
          })

          return results;
        },


    /**
    * Returns a short version based on the RDF type
    * @param {string} type - the URI of the type
    * @return {string} - a MADSRDF type of the string
    */
    rdfType: function(type){
      var rdftype = null;

      if (type == 'http://www.loc.gov/mads/rdf/v1#PersonalName' || type == 'http://id.loc.gov/ontologies/bibframe/Person') {
        rdftype = 'PersonalName';
      } else if (type == 'http://id.loc.gov/ontologies/bibframe/Topic' || type == 'http://www.loc.gov/mads/rdf/v1#Topic') {
        rdftype = 'Topic';
      } else if (type == 'http://www.loc.gov/mads/rdf/v1#Place' || type == 'http://id.loc.gov/ontologies/bibframe/Place' || type == 'http://www.loc.gov/mads/rdf/v1#Geographic' || type == 'http://www.loc.gov/mads/rdf/v1#HierarchicalGeographic') {
        rdftype = 'Geographic';
      } else if (type == 'http://www.loc.gov/mads/rdf/v1#Temporal'){
        rdftype= 'Temporal';
      } else if (type == 'http://www.loc.gov/mads/rdf/v1#Organization' || type == 'http://www.loc.gov/mads/rdf/v1#CorporateName' || type == 'http://id.loc.gov/ontologies/bibframe/Organization') {
        rdftype = 'CorporateName';
      } else if (type == 'http://www.loc.gov/mads/rdf/v1#Family' || type == 'http://id.loc.gov/ontologies/bibframe/Family') {
        rdftype = "FamilyName";
      } else if (type == 'http://www.loc.gov/mads/rdf/v1#Meeting' || type == 'http://id.loc.gov/ontologies/bibframe/Meeting') {
        rdftype = 'ConferenceName';
      } else if (type == 'http://www.loc.gov/mads/rdf/v1#Jurisdiction' || type == 'http://id.loc.gov/ontologies/bibframe/Jurisdiction') {
        rdftype = 'Geographic';
      } else if (type == 'http://id.loc.gov/ontologies/bibframe/GenreForm' || type == 'http://www.loc.gov/mads/rdf/v1#GenreForm') {
        rdftype = 'GenreForm';
      } else if (type == 'http://id.loc.gov/ontologies/bibframe/Role') {
        rdftype = 'Role';
      }else if (type == 'http://id.loc.gov/ontologies/madsrdf/v1.html#ComplexSubject') {
        rdftype = 'ComplexSubject';
      }else if (type == 'http://www.loc.gov/mads/rdf/v1#NameTitle') {
        rdftype = 'NameTitle';
      }else if (type == 'http://www.loc.gov/mads/rdf/v1#Title') {
        rdftype = 'Title';
      }else if (type == 'http://www.loc.gov/mads/rdf/v1#ComplexSubject') {
        rdftype = 'ComplexSubject';
      }else if (type == 'Q5') {
        rdftype = 'PersonalName';
      }else if (type == 'http://id.loc.gov/ontologies/bibframe/Work') {
        rdftype = 'Work';
      }else if (type == 'http://id.loc.gov/ontologies/bibframe/Instance') {
        rdftype = 'Instance';
      }










      return rdftype;
    },



    fetchBfdbXML: async function(url){

        // bdfb quirk /works/ only serve xml at .rdf
        if (url.includes('/works/')){
          url = url.replace(/\.jsonld/,'.rdf')
        }

        url = url.replace(/\.jsonld/,'.xml')

        if (!url.includes('?')){
          url = url + '?nocache='+Date.now()
        }

        let r
        try{
          r = await this.fetchSimpleLookup(url)
        }catch (error) {
          r = 'ERROR: Error fetching record.'
        }
        return r
    },



    /**
    *
    * @typedef {subjectLinkModeResolveLCSHResult} subjectLinkModeResolveLCSHResult
    * @property {string} lccn - the lccn searched
    */

    /**
    *
    * @async
    * @param {string} lcsh - the LCSH string MARC encoded
    * @return {subjectLinkModeResolveLCSHResult} - A {@link subjectLinkModeResolveLCSHResult} result
    */

    subjectLinkModeResolveLCSH: async function(lcsh, searchType=null){
      if (this.subjectSearchActive){
        for (let controller in this.controllers){
          this.controllers[controller].abort()
          this.controllers[controller] = new AbortController()
        }
      }
      this.subjectSearchActive = true

      let result = {
        resultType: '',
        msg: ''
      }

      let regexResults

      lcsh=lcsh.trim()

      lcsh = lcsh.normalize()

      if (!lcsh){
        result.resultType = 'ERROR'
        result.msg = 'REGEX Error: That value doesn\'t look like a valid MARC encoded LCSH string (undefined)'
      }else if (lcsh && typeof lcsh != 'string'){
        result.resultType = 'ERROR'
        result.msg = 'REGEX Error: That value doesn\'t look like a valid MARC encoded LCSH string (not string)'
      }

      lcsh=lcsh.replace(/[\|\$\‡ǂ]{1}[bcdtq]{1}/g, ' ').replace(/\s{2,}/g, ' ')

      // .replace(/\$b/g,' ').replace(/\|b/g,' ').replace(/‡b/g,' ')
      //          .replace(/\$c/g,'').replace(/\|c/g,'').replace(/‡c/g,'')
      //          .replace(/\$d/g,'').replace(/\|d/g,'').replace(/‡d/g,'')
      //          .replace(/\s{2,}/g, ' ')

      // if it doesn't have a $a or ‡a in the start of the string add it
      // often times copying from a system they dont include the $a
      if (lcsh.substring(0,2) != '$a' && lcsh.substring(0,2) != '‡a' && lcsh.substring(0,2) != '|a' && lcsh.substring(0,2) != 'ǂa'){
        lcsh = '$a' + lcsh
      }

      // check to see if there are two geographic headings in a row, if there is then
      // it is likely a indirect geographic so collapse the $zABCD$zXYZ into $zABCD--XYZ
      if (lcsh.match(/[$‡ǂ|]z.*([$‡ǂ|]z.*)/) && lcsh.match(/[$‡ǂ|]z.*([$‡ǂ|]z.*)/).length === 2){
        let secondDollarZ = lcsh.match(/[$‡ǂ|]z.*([$‡ǂ|]z.*)/)[1]
        let collapsedDollarZ
        if (lcsh.match(/[$]z.*([$]z.*)/)){
          collapsedDollarZ = secondDollarZ.replace('$z','--')
        }else if (lcsh.match(/[|]z.*([|]z.*)/)){
          collapsedDollarZ = secondDollarZ.replace('|z','--')
        } else if (lcsh.match(/[ǂ]z.*([ǂ]z.*)/)){
          collapsedDollarZ = secondDollarZ.replace('ǂz','--')
        }else {
          collapsedDollarZ = secondDollarZ.replace('‡z','--')
        }
        lcsh = lcsh.replace(secondDollarZ,collapsedDollarZ)

        //if there is a space before the hyphens remove it. It prevents matches
        if (lcsh.includes(" --")){
          lcsh = lcsh.replace(" --", "--")
        }
        //Also remove spaces after the hyphens
        if (lcsh.includes("-- ")){
          lcsh = lcsh.replace("-- ", "--")
        }

      }
      // ǂa Istanbul (Turkey) ǂx History ǂy Siege, 1453
      // first we have to test the encoded string to see if it is valid
      let dollarCount = lcsh.split(/[$‡ǂ|]/).length-1

      if (dollarCount > 0){
        if (dollarCount == 1){
          regexResults = lcsh.match(/([$‡ǂ|][avxyz].*)/)
        }else if (dollarCount == 2){
          regexResults = lcsh.match(/([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)/)
        }else if (dollarCount == 3){
          regexResults = lcsh.match(/([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)/)
        }else if (dollarCount == 4){
          regexResults = lcsh.match(/([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)/)
        }else if (dollarCount == 5){
          regexResults = lcsh.match(/([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)/)
        }else if (dollarCount == 6){
          regexResults = lcsh.match(/([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)/)
        }else if (dollarCount == 7){
          regexResults = lcsh.match(/([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)/)
        }else if (dollarCount == 8){
          regexResults = lcsh.match(/([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)([$‡ǂ|][avxyz].*)/)
        }else{
          result.resultType = 'ERROR'
          result.msg = 'REGEX Error: That value doesn\'t look like a valid MARC encoded LCSH string (too long? invalid format?)'
        }

        // console.log('regexResults',regexResults)
        try{
          regexResults = regexResults.slice(1,regexResults.length)
          for (let r of regexResults){
            if (
                // r.slice(0,2).toLowerCase() != '$v' &&
                r.slice(0,2).toLowerCase() != '$a' &&
                r.slice(0,2).toLowerCase() != '$x' &&
                r.slice(0,2).toLowerCase() != '$y' &&
                r.slice(0,2).toLowerCase() != '$z' &&
                // r.slice(0,2).toLowerCase() != '‡v' &&
                r.slice(0,2).toLowerCase() != '‡a' &&
                r.slice(0,2).toLowerCase() != '‡x' &&
                r.slice(0,2).toLowerCase() != '‡y' &&
                r.slice(0,2).toLowerCase() != '‡z' &&
                // r.slice(0,2).toLowerCase() != '|v' &&
                r.slice(0,2).toLowerCase() != '|a' &&
                r.slice(0,2).toLowerCase() != '|x' &&
                r.slice(0,2).toLowerCase() != '|y' &&
                r.slice(0,2).toLowerCase() != '|z' &&
                // r.slice(0,2).toLowerCase() != 'ǂv' &&
                r.slice(0,2).toLowerCase() != 'ǂa' &&
                r.slice(0,2).toLowerCase() != 'ǂx' &&
                r.slice(0,2).toLowerCase() != 'ǂy' &&
                r.slice(0,2).toLowerCase() != 'ǂz'
                ){
              // console.log(r.slice(0,2).toLowerCase())
              result.resultType = 'ERROR'
              result.msg = 'REGEX Error: That value doesn\'t look like a valid MARC encoded LCSH string (error spliting into seperate values)'
            }
          }
        }catch{
          result.resultType = 'ERROR'
          result.msg = 'REGEX Error: That value doesn\'t look like a valid MARC encoded LCSH string (error spliting into seperate values)'
        }


      }else{
        result.resultType = 'ERROR'
        result.msg = 'REGEX Error: That value doesn\'t look like a valid MARC encoded LCSH string'
      }

      if (result.resultType == 'ERROR'){ return result}

      // it looks like its probably well formated marc lcsh heading
      let headings = regexResults.slice(0,regexResults.length).map((r)=>{
        return {
          type: r.slice(1,2),
          label: r.slice(2,r.length).trim().replace(/\.[$‡ǂ|]/gu, '').replace(/\.$/,'') // remove any trailing periods
        }
      })

      // mark which ones are subdivisions
      for (const [i, r] of headings.entries()) {
        if (i > 0){
          r.subdivision = true
          r.primary = false
        }else{
          r.subdivision = false
          r.primary = true
        }

        // and their type if it is easily known, set it to default topic
        if (r.type == 'a'){
          r.rdfType = 'http://www.loc.gov/mads/rdf/v1#Topic'
        } else if (r.type == 'v'){
          r.rdfType = 'http://www.loc.gov/mads/rdf/v1#GenreForm'
        } else if (r.type == 'x'){
          r.rdfType = 'http://www.loc.gov/mads/rdf/v1#Topic'
        } else if (r.type == 'z'){
          r.rdfType = 'http://www.loc.gov/mads/rdf/v1#Geographic'
        } else if (r.type == 'y'){
          r.rdfType = 'http://www.loc.gov/mads/rdf/v1#Temporal'
        } else{
          r.rdfType = 'http://www.loc.gov/mads/rdf/v1#Topic'
        }


      }

      // the complex heading is just xyz--abc--mnl used to see if the full heading is already authorized
      let complexHeading = headings.map((r)=>{ return r.label }).join('--')
      let subjectUrlComplex = useConfigStore().lookupConfig['http://id.loc.gov/authorities/subjects'].modes[0]['LCSH All'].url.replace('<QUERY>',complexHeading).replace('&count=25','&count=5').replace("<OFFSET>", "1")+'&rdftype=ComplexType'
      let searchPayloadSubjectsComplex = {
        processor: 'lcAuthorities',
        url: [subjectUrlComplex],
        searchValue: complexHeading
      }

      for (let heading of headings){
        let foundHeading = false
        // console.log("---------------------\n",heading,"\n------------------------\n")

        // if after the first loop looking at the piramry if it hits a full authorized complex stop looping
        if (result && result.resultType && result.resultType=='COMPLEX'){
          break
        }

        let searchVal = heading.label
        //encode the URLs
        searchVal = encodeURIComponent(searchVal)

        // we'll define all this for each one but not nessisarly use all of them

        let namesUrl = useConfigStore().lookupConfig['http://preprod.id.loc.gov/authorities/names'].modes[0]['NAF Auth Names'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1")
        let namesUrlSubdivision = useConfigStore().lookupConfig['http://preprod.id.loc.gov/authorities/names'].modes[0]['NAF Geographic'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1")+'&memberOf=http://id.loc.gov/authorities/subjects/collection_Subdivisions'

        let subjectUrlSimple = useConfigStore().lookupConfig['http://id.loc.gov/authorities/subjects'].modes[0]['LCSH All'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1")+'&rdftype=SimpleType'
        let subjectUrlSimpleSubdivison = useConfigStore().lookupConfig['http://id.loc.gov/authorities/subjects'].modes[0]['LCSH All'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1")+'&rdftype=SimpleType&memberOf=http://id.loc.gov/authorities/subjects/collection_TopicSubdivisions'
        let subjectUrlTemporal = useConfigStore().lookupConfig['http://id.loc.gov/authorities/subjects'].modes[0]['LCSH All'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1")+'&memberOf=http://id.loc.gov/authorities/subjects/collection_TemporalSubdivisions'
        let subjectUrlGenre = useConfigStore().lookupConfig['http://id.loc.gov/authorities/subjects'].modes[0]['LCSH All'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1")+'&rdftype=GenreForm'

        // let worksUrlAnchored = useConfigStore().lookupConfig['https://preprod-8080.id.loc.gov/resources/works'].modes[0]['Works - Left Anchored'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1")
        let hubsUrlAnchored = useConfigStore().lookupConfig['https://preprod-8080.id.loc.gov/resources/hubs'].modes[0]['Hubs - Left Anchored'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1")

        let subjectUrlHierarchicalGeographic = useConfigStore().lookupConfig['HierarchicalGeographic'].modes[0]['All'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1")
        let subjectUrlHierarchicalGeographicLCSH = useConfigStore().lookupConfig['http://id.loc.gov/authorities/subjects'].modes[0]['LCSH All'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1")+ '&rdftype=HierarchicalGeographic'
        let subjectUrlGeographicSubdivision = useConfigStore().lookupConfig['HierarchicalGeographic'].modes[0]['All'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1").replace("rdftype=HierarchicalGeographic", "rdftype=Geographic")

        let subjectUrlGeographicLCSH = useConfigStore().lookupConfig['http://id.loc.gov/authorities/subjects'].modes[0]['LCSH All'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1")+'&rdftype=Geographic&memberOf=http://id.loc.gov/authorities/subjects/collection_Subdivisions'
        let subjectUrlGeographicLCNAF = useConfigStore().lookupConfig['http://preprod.id.loc.gov/authorities/names'].modes[0]['NAF Geographic'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1");

        let subjectChildren = useConfigStore().lookupConfig['http://id.loc.gov/authorities/childrensSubjects'].modes[0]['LCSHAC All'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=5').replace("<OFFSET>", "1")
        let childrenSubjectSubdivision = useConfigStore().lookupConfig['http://id.loc.gov/authorities/childrensSubjects'].modes[0]['LCSHAC All'].url.replace('<QUERY>',searchVal).replace('&count=25','&count=4').replace("<OFFSET>", "1")+'&memberOf=http://id.loc.gov/authorities/subjects/collection_Subdivisions'

        searchVal = decodeURIComponent(searchVal)

        const exactUri = 'https://preprod-8080.id.loc.gov/authorities/<SCHEME>/label/' + searchVal
        let exactName = exactUri.replace('<SCHEME>', 'names')
        let exactSubject = exactUri.replace('<SCHEME>', 'subjects')

        let exactPayloadName = {
          processor: 'lcAuthorities',
          url: [exactName],
          searchValue: searchVal,
          subjectSearch: true,
          signal: this.controllers.exactName.signal,
        }

        let exactPayloadSubject = {
          processor: 'lcAuthorities',
          url: [exactSubject],
          searchValue: searchVal,
          subjectSearch: true,
          signal: this.controllers.exactSubject.signal,
        }

        // console.log('subjectUrlSimpleSubdivison',subjectUrlSimpleSubdivison)
        let searchPayloadNames = {
          processor: 'lcAuthorities',
          url: [namesUrl],
          searchValue: searchVal,
          signal: this.controllers.controllerNames.signal
        }
        let searchPayloadNamesSubdivision = {
          processor: 'lcAuthorities',
          url: [namesUrlSubdivision],
          searchValue: searchVal,
          signal: this.controllers.controllerNamesSubdivision.signal
        }

        let searchPayloadSubjectsSimple = {
          processor: 'lcAuthorities',
          url: [subjectUrlSimple],
          searchValue: searchVal,
          signal: this.controllers.controllerSubjectsSimple.signal
        }
        let searchPayloadSubjectsSimpleSubdivision = {
          processor: 'lcAuthorities',
          url: [subjectUrlSimpleSubdivison],
          searchValue: searchVal,
          signal: this.controllers.controllerPayloadSubjectsSimpleSubdivision.signal
        }

        let searchPayloadTemporal = {
          processor: 'lcAuthorities',
          url: [subjectUrlTemporal],
          searchValue: searchVal,
          signal: this.controllers.controllerSubjectsSimple.signal
        }

        let searchPayloadGeographicSubdivision = {
          processor: 'lcAuthorities',
          url: [subjectUrlGeographicSubdivision],
          searchValue: searchVal,
          signal: this.controllers.exactName.signal
        }

        let searchPayloadHierarchicalGeographic = {
          processor: 'lcAuthorities',
          url: [subjectUrlHierarchicalGeographic],
          searchValue: searchVal,
          signal: this.controllers.controllerHierarchicalGeographic.signal
        }
        let searchPayloadHierarchicalGeographicLCSH = {
          processor: 'lcAuthorities',
          url: [subjectUrlHierarchicalGeographicLCSH],
          searchValue: searchVal,
          signal: this.controllers.controllerHierarchicalGeographicLCSH.signal
        }

        let searchPayloadGeographicLCSH = {
          processor: 'lcAuthorities',
          url: [subjectUrlGeographicLCSH],
          searchValue: searchVal,
          signal: this.controllers.controllerSubjectsSimple.signal
        }
        let searchPayloadGeographicLCNAF = {
          processor: 'lcAuthorities',
          url: [subjectUrlGeographicLCNAF],
          searchValue: searchVal,
          signal: this.controllers.controllerNames.signal
        }

        let searchPayloadHubsAnchored = {
          processor: 'lcAuthorities',
          url: [hubsUrlAnchored],
          searchValue: searchVal,
          signal: this.controllers.controllerHubsAnchored.signal
        }

        let searchPayloadChildren = {
          processor: 'lcAuthorities',
          url: [subjectChildren],
          searchValue: searchVal,
          signal: this.controllers.controllerCyak.signal
        }

        let searchPayloadChildrenSub = {
          processor: 'lcAuthorities',
          url: [childrenSubjectSubdivision],
          searchValue: searchVal,
          signal: this.controllers.controllerCyak.signal
        }

        let resultsNames =[]
        let resultsNamesSubdivision =[]


        let resultsSubjectsSimple=[]
        let resultsSubjectsComplex=[]

        let resultsGeographicSubdivisions=[]
        let resultsHierarchicalGeographic=[]
        let resultsHierarchicalGeographicLCSH=[]

        // let resultsWorksAnchored=[]
        let resultsHubsAnchored=[]
        let resultsPayloadSubjectsSimpleSubdivision=[]
        let resultsPayloadSubjectsTemporal=[]

        let resultsGeographicLCNAF =[]
        let resultsGeographicLCSH =[]

        let resultsChildren = []
        let resultsChildrenSubDiv = []

        let resultsGenre=[]

        let resultsExactName = []
        let resultsExactSubject = []

        // if it is a primary heading then we need to search LCNAF, HUBS, WORKS, and simple subjects, and do the whole thing with complex subjects
        if (heading.primary){
          // resultsNames = await this.searchComplex(searchPayloadNames)
          [resultsNames, resultsNamesSubdivision, resultsSubjectsSimple, resultsPayloadSubjectsSimpleSubdivision, resultsSubjectsComplex, resultsHierarchicalGeographic,resultsHierarchicalGeographicLCSH, resultsHubsAnchored, resultsChildren, resultsChildrenSubDiv, resultsExactName, resultsExactSubject] = await Promise.all([
              this.searchComplex(searchPayloadNames),
              this.searchComplex(searchPayloadNamesSubdivision),
              this.searchComplex(searchPayloadSubjectsSimple),
              this.searchComplex(searchPayloadSubjectsSimpleSubdivision),
              this.searchComplex(searchPayloadSubjectsComplex),
              this.searchComplex(searchPayloadHierarchicalGeographic),
              this.searchComplex(searchPayloadHierarchicalGeographicLCSH),
              // this.searchComplex(searchPayloadWorksAnchored),
              this.searchComplex(searchPayloadHubsAnchored),
              this.searchComplex(searchPayloadChildren),
              this.searchComplex(searchPayloadChildrenSub),
              this.searchExact(exactPayloadName),
              this.searchExact(exactPayloadSubject),
          ]);

          // console.log("searchPayloadSubjectsSimpleSubdivision",searchPayloadSubjectsSimpleSubdivision)
          // console.log("resultsPayloadSubjectsSimpleSubdivision",resultsPayloadSubjectsSimpleSubdivision)

          // take out the literal values that are automatically added
          resultsNames = resultsNames.filter((r)=>{ return (!r.literal) })
          resultsNamesSubdivision = resultsNamesSubdivision.filter((r)=>{ return (!r.literal) })
          resultsSubjectsSimple = resultsSubjectsSimple.filter((r)=>{ return (!r.literal) })
          resultsSubjectsComplex = resultsSubjectsComplex.filter((r)=>{ return (!r.literal) })
          resultsHierarchicalGeographic = resultsHierarchicalGeographic.filter((r)=>{ return (!r.literal) })
          resultsHierarchicalGeographicLCSH = resultsHierarchicalGeographicLCSH.filter((r)=>{ return (!r.literal) })
          // resultsWorksAnchored = resultsWorksAnchored.filter((r)=>{ return (!r.literal) })
          resultsHubsAnchored = resultsHubsAnchored.filter((r)=>{ return (!r.literal) })
          // resultsPayloadSubjectsSimpleSubdivision = resultsPayloadSubjectsSimpleSubdivision.filter((r)=>{ return (!r.literal) })
          resultsChildren = resultsChildren.filter((r)=>{ return (!r.literal) })
          resultsChildrenSubDiv = resultsChildrenSubDiv.filter((r)=>{ return (!r.literal) })

          // resultsExactName = resultsExactName.filter((term) =>  Object.keys(term).includes("suggestLabel") )
          resultsExactSubject = resultsExactSubject.filter((term) =>  Object.keys(term).includes("suggestLabel") )

          // console.log("Yeeth")
          // console.log("resultsNames",resultsNames)
          // console.log("resultsNamesSubdivision",resultsNamesSubdivision)
          // console.log("resultsSubjectsSimple",resultsSubjectsSimple)
          // console.log("resultsSubjectsComplex",resultsSubjectsComplex)
          // console.log("resultsHierarchicalGeographic",resultsHierarchicalGeographic)
          // console.log("resultsHierarchicalGeographicLCSH",resultsHierarchicalGeographicLCSH)
          // console.log("resultsHubsAnchored",resultsHubsAnchored)
          // console.log("resultsExactName",resultsExactName)
          // console.log("resultsExactSubject",resultsExactSubject)

          // first see if we matched the whole thing
          // console.log("resultsSubjectsComplex",resultsSubjectsComplex)
          // console.log("heading",heading)
          if (resultsSubjectsComplex.length>0){
            for (let r of resultsSubjectsComplex){
              // console.log("r ",r)
              if (complexHeading.toLowerCase().trim().toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '')){
                result.resultType = 'COMPLEX'
                r.heading = heading
                result.hit = r
                // console.log("r",r)
                foundHeading=true
                // if it's not a subdivision stop looking, otherwise keep looking
                if (!r.extra.collections.includes("http://id.loc.gov/authorities/subjects/collection_Subdivisions")){
                  break
                }

              }
            }
            if (foundHeading){ break }
          }


          // // if not see if we matched a LCNAF for the first part
          // if (resultsNames.length>0){
          //   for (let r of resultsNames){
          //     if (heading.label.toLowerCase().trim() == r.label.toLowerCase().trim()){
          //       result.resultType = 'PRECOORD-LCNAF'
          //       result.hit = r
          //     }
          //   }
          //   if (result.resultType=='COMPLEX'){ break }
          // }


          // remove any sub divisions from the main one
          let subdivisionUris = resultsPayloadSubjectsSimpleSubdivision.map(  (r) => { return r.uri } )
          resultsSubjectsSimple = resultsSubjectsSimple.filter((r) => { return subdivisionUris.indexOf(r.uri) } )

          // do the same for names
          subdivisionUris = resultsNamesSubdivision.map(  (r) => { return r.uri } )
          resultsNames = resultsNames.filter((r) => { return subdivisionUris.indexOf(r.uri) } )

          // console.log("resultsSubjectsSimple",resultsSubjectsSimple)

          // there's an exact match on the Known-Label lookup
          let exact = resultsExactSubject.concat(resultsExactName)
          if (exact.length > 0){ // if there's only 1 exact match, use it.
            for (let r of exact){
              if ( heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '') || (r.vlabel && heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.vlabel.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')) ){
                result.resultType = 'KNOWN-LABEL'
                if (!result.hit){ result.hit = [] }
                r.heading = heading
                result.hit.push(r)
                foundHeading = true
                break
              }
            }
            if (foundHeading){ continue }
          }

          // see if there is a match for CYAK
          if (searchType && searchType.includes(":Topic:Childrens:")){
            if (resultsChildren.length>0){
              for (let r of resultsChildren){
                // lower case, remove end space, make double whitespace into one and remove any punctuation
                if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '') || heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.vlabel.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
                  result.resultType = 'PRECOORD-LCSH'
                  if (!result.hit){ result.hit = [] }
                  r.heading = heading
                  result.hit.push(r)
                  foundHeading = true
                  break
                }
              }
              if (foundHeading){ continue }
            }
          } else {
            // if not see if we matched a simple subject that is not a subdivison
            if (resultsSubjectsSimple.length>0){
              for (let r of resultsSubjectsSimple){
                // lower case, remove end space, make double whitespace into one and remove any punctuation
                if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '') || heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.vlabel.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
                  result.resultType = 'PRECOORD-LCSH'
                  if (!result.hit){ result.hit = [] }
                  r.heading = heading
                  result.hit.push(r)
                  foundHeading = true
                  break
                }
              }
              if (foundHeading){ continue }
            }
          }

          // see if we matched a LCNAF name as primary compontant
          if (resultsNames.length>0){
            for (let r of resultsNames){
              // lower case, remove end space, make double whitespace into one and remove any punctuation
              if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
                result.resultType = 'PRECOORD-NAF'
                if (!result.hit){ result.hit = [] }
                r.heading = heading
                result.hit.push(r)
                foundHeading = true
                break
              }
            }
            if (foundHeading){ continue }
          }

          // see if we matched a Work name as primary compontant
          // if (resultsWorksAnchored.length>0){
          //   for (let r of resultsWorksAnchored){
          //     // lower case, remove end space, make double whitespace into one and remove any punctuation
          //     if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
          //       result.resultType = 'PRECOORD-WORK'
          //       if (!result.hit){ result.hit = [] }
          //       r.heading = heading
          //       result.hit.push(r)
          //       foundHeading = true
          //       break
          //     }
          //   }
          //   if (foundHeading){ continue }
          // }

          // see if we matched a Hub name as primary compontant
          if (resultsHubsAnchored.length>0){
            for (let r of resultsHubsAnchored){
              // lower case, remove end space, make double whitespace into one and remove any punctuation
              if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
                result.resultType = 'PRECOORD-HUB'
                if (!result.hit){ result.hit = [] }
                r.heading = heading
                result.hit.push(r)
                foundHeading = true
                break
              }
            }
            if (foundHeading){ continue }
          }

          if (!foundHeading){
            if (!result.hit){ result.hit = [] }
            // wasn't found, we need to make it a literal
            result.hit.push(        {
              label: heading.label,
              suggestLabel: heading.label,
              uri: null,
              literal: true,
              depreciated: false,
              extra: '',
              heading: heading
            })
          }


        }else{ // is not primary
          // since it is not the primary it is going to be a subdivision
          // and we have some options that cannot happen like names/works/hubs
          // next we narrow it down furtrher to the type of subdivision
          //
          //

          if (heading.type === 'z'){ // geographic

            // we need to search both direct and indirect headings
            [resultsGeographicSubdivisions, resultsHierarchicalGeographic,resultsHierarchicalGeographicLCSH, resultsGeographicLCNAF, resultsGeographicLCSH] = await Promise.all([
                this.searchComplex(searchPayloadGeographicSubdivision),
                this.searchComplex(searchPayloadHierarchicalGeographic),
                this.searchComplex(searchPayloadHierarchicalGeographicLCSH),
                this.searchComplex(searchPayloadGeographicLCNAF),
                this.searchComplex(searchPayloadGeographicLCSH)
            ]);

            resultsGeographicSubdivisions = resultsGeographicSubdivisions.filter((r)=>{ return (!r.literal) })
            resultsHierarchicalGeographic = resultsHierarchicalGeographic.filter((r)=>{ return (!r.literal) })
            resultsHierarchicalGeographicLCSH = resultsHierarchicalGeographicLCSH.filter((r)=>{ return (!r.literal) })
            resultsGeographicLCNAF = resultsGeographicLCNAF.filter((r)=>{ return (!r.literal) })
            resultsGeographicLCSH = resultsGeographicLCSH.filter((r)=>{ return (!r.literal) })

            if (resultsGeographicSubdivisions.length > 0){
              for (let r of resultsGeographicSubdivisions){
                // lower case, remove end space, make double whitespace into one and remove any punctuation
                if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
                  r.heading = heading
                  result.hit.push(r)

                  foundHeading = true
                  break
                }
              }
              if (foundHeading){ continue }
            }

            if (resultsHierarchicalGeographic.length>0){
              for (let r of resultsHierarchicalGeographic){
                // lower case, remove end space, make double whitespace into one and remove any punctuation
                if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
                  r.heading = heading
                  result.hit.push(r)

                  foundHeading = true
                  break
                }
              }
              if (foundHeading){ continue }
            }
            if (resultsHierarchicalGeographicLCSH.length>0){
              for (let r of resultsHierarchicalGeographicLCSH){
                // lower case, remove end space, make double whitespace into one and remove any punctuation
                if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
                  r.heading = heading
                  result.hit.push(r)

                  foundHeading = true
                  break
                }
              }
              if (foundHeading){ continue }
            }


            if (resultsGeographicLCNAF.length>0){
              for (let r of resultsGeographicLCNAF){
                // lower case, remove end space, make double whitespace into one and remove any punctuation
                if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
                  r.heading = heading
                  result.hit.push(r)


                  foundHeading = true
                  break
                }
              }
              if (foundHeading){ continue }
            }
            if (resultsGeographicLCSH.length>0){
              for (let r of resultsGeographicLCSH){
                // lower case, remove end space, make double whitespace into one and remove any punctuation
                if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
                  r.heading = heading
                  result.hit.push(r)


                  foundHeading = true
                  break
                }
              }
              if (foundHeading){ continue }
            }

            if (!foundHeading){
              // wasn't found, we need to make it a literal
              result.hit.push(        {
                label: heading.label,
                suggestLabel: heading.label,
                uri: null,
                literal: true,
                depreciated: false,
                extra: '',
                heading: heading
              })
            }

          } else if (heading.type === 'x' || heading.type === 'a'){ // general topical subdivision

            [resultsPayloadSubjectsSimpleSubdivision] = await Promise.all([
                this.searchComplex(searchPayloadSubjectsSimpleSubdivision)
            ]);

            // take out the literal values that are automatically added
            resultsPayloadSubjectsSimpleSubdivision = resultsPayloadSubjectsSimpleSubdivision.filter((r)=>{ return (!r.literal) })
            if (resultsPayloadSubjectsSimpleSubdivision.length>0){
              for (let r of resultsPayloadSubjectsSimpleSubdivision){
                // lower case, remove end space, make double whitespace into one and remove any punctuation
                if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
                  r.heading = heading
                  result.hit.push(r)


                  foundHeading = true
                }
              }
              if (foundHeading){ continue }
            }

            //CYAK subdivisions
            if (resultsChildrenSubDiv.length>0 && searchType.includes(":Topic:Childrens:")){
              for (let r of resultsChildrenSubDiv){
                // lower case, remove end space, make double whitespace into one and remove any punctuation
                if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
                  r.heading = heading
                  result.hit.push(r)


                  foundHeading = true
                }
              }
              if (foundHeading){ continue }
            }


            if (!foundHeading){
              // wasn't found, we need to make it a literal
              result.hit.push(        {
                label: heading.label,
                suggestLabel: heading.label,
                uri: null,
                literal: true,
                depreciated: false,
                extra: '',
                heading: heading
              })
            }



          } else if (heading.type === 'y'){ // Temporal

            [resultsPayloadSubjectsTemporal] = await Promise.all([
                this.searchComplex(searchPayloadTemporal)
            ]);

            // take out the literal values that are automatically added
            resultsPayloadSubjectsTemporal = resultsPayloadSubjectsTemporal.filter((r)=>{ return (!r.literal) })
            if (resultsPayloadSubjectsTemporal.length>0){
              for (let r of resultsPayloadSubjectsTemporal){
                // lower case, remove end space, make double whitespace into one and remove any punctuation
                if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
                  r.heading = heading
                  result.hit.push(r)


                  foundHeading = true
                }
              }
              if (foundHeading){ continue }
            }


            if (!foundHeading){
              // wasn't found, we need to make it a literal
              result.hit.push(        {
                label: heading.label,
                suggestLabel: heading.label,
                uri: null,
                literal: true,
                depreciated: false,
                extra: '',
                heading: heading
              })
            }


          }

          // else if (heading.type === 'v'){ // Genre

          //   [resultsGenre] = await Promise.all([
          //       this.searchComplex(searchPayloadGenre)
          //   ]);

          //   // take out the literal values that are automatically added
          //   resultsGenre = resultsGenre.filter((r)=>{ return (!r.literal) })
          //   if (resultsGenre.length>0){
          //     for (let r of resultsGenre){
          //       // lower case, remove end space, make double whitespace into one and remove any punctuation
          //       if (heading.label.toLowerCase().trim().replace(/\s+/g,' ').replace(/[\p{P}$+<=>^`|~]/gu, '') == r.label.toLowerCase().trim().replace(/[\p{P}$+<=>^`|~]/gu, '')){
          //         r.heading = heading
          //         result.hit.push(r)


          //         foundHeading = true
          //       }
          //     }
          //     if (foundHeading){ continue }
          //   }


          //   if (!foundHeading){
          //     // wasn't found, we need to make it a literal
          //     result.hit.push(        {
          //       label: heading.label,
          //       suggestLabel: heading.label,
          //       uri: null,
          //       literal: true,
          //       depreciated: false,
          //       extra: '',
          //       heading: heading
          //     })
          //   }


          // }
        }
      }

      // we want to double check the rdfType heading to make sure if we need to ask id to get more clarity about the rdfType

      if (Array.isArray(result.hit)){
        // it wont be an array if its a complex heading
        for (let r of result.hit){
          if (!r.literal){  //&& r.uri.indexOf('id.loc.gov/authorities/names/') > 0
            r.heading.rdfType = "http://www.loc.gov/mads/rdf/v1#" + r.extra.rdftypes[0] //responseUri
          }
        }

        for (let r of result.hit){
            r.marcKey = r.extra.marcKey
        }

      }else if (result.hit && result.resultType == 'COMPLEX') {
        // if they are adding a complex value still need to lookup the marc key
        // let marcKeyResult = await this.returnMARCKey(result.hit.uri + '.madsrdf_raw.jsonld')

        result.hit.marcKey = result.hit.extra.marcKey
      }
      // console.log("result",result)

      this.subjectSearchActive = false

      return result
    },

    /**
    * Send the URI it returns the URI to the MADS RDF type, mostly used for authoirties/names uris from id.loc.gov
    * @async
    * @param {string} uri - the URI to the authority we want to find the RDF type for
    * @return {string} - The URI of the likely MADSRDF rdf type
    */
    returnRDFType: async function(uri){
      uri=uri.trim()
      let uriToLookFor = uri

      // just clean up the URI a little we are probably asking for a id.loc.gov authority url
      if (uri.indexOf('id.loc.gov')>-1){

        // most uris in the id.loc.gov dataset do not have https in the data uris
        uriToLookFor = uriToLookFor.replace('https://','http://')

        uriToLookFor = uriToLookFor.replace('.madsrdf_raw.jsonld','')

        // any trailing slashers
        if (uri[uri.length-1] === '/'){
          uri = uri.slice(0,-2)
        }

        uri=uri.replace('.html','.json')

        // add in the filetype for the request if not yet
        if (uri.indexOf('.json')===-1){
          uri=uri+'.json'
        }
      }

      let data = await this.fetchSimpleLookup(uri,true)

      if (uri.indexOf('id.loc.gov')>-1){

        for (let d of data){

          // loop through the graphs
          if (d && d['@id'] && d['@id'] == uriToLookFor){
            // this is the right graph
            if (d['@type']){
              for (let type of d['@type']){

                // for now we are looking for spefic mads types
                if (type == 'http://www.loc.gov/mads/rdf/v1#Temporal'){ return 'http://www.loc.gov/mads/rdf/v1#Temporal'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#ComplexSubject'){ return 'http://www.loc.gov/mads/rdf/v1#ComplexSubject'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#ConferenceName'){ return 'http://www.loc.gov/mads/rdf/v1#ConferenceName'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#CorporateName'){ return 'http://www.loc.gov/mads/rdf/v1#CorporateName'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#FamilyName'){ return 'http://www.loc.gov/mads/rdf/v1#FamilyName'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#Geographic'){ return 'http://www.loc.gov/mads/rdf/v1#Geographic'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#GenreForm'){ return 'http://www.loc.gov/mads/rdf/v1#GenreForm'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#Language'){ return 'http://www.loc.gov/mads/rdf/v1#Language'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#MainTitleElement'){ return 'http://www.loc.gov/mads/rdf/v1#MainTitleElement'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#Meeting'){ return 'http://www.loc.gov/mads/rdf/v1#Meeting'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#NameTitle'){ return 'http://www.loc.gov/mads/rdf/v1#NameTitle'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#PersonalName'){ return 'http://www.loc.gov/mads/rdf/v1#PersonalName'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#Temporal'){ return 'http://www.loc.gov/mads/rdf/v1#Temporal'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#Title'){ return 'http://www.loc.gov/mads/rdf/v1#Title'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#Topic'){ return 'http://www.loc.gov/mads/rdf/v1#Topic'}
                else if(type == 'http://www.loc.gov/mads/rdf/v1#SimpleType'){ return 'http://www.loc.gov/mads/rdf/v1#SimpleType'}
              }
            }
          }
        }
      }

      return false

    },

    /**
    * Send the URI it returns the MARC Key, mostly used for authoirties/names uris from id.loc.gov
    * @async
    * @param {string} uri - the URI to the authority we want to find the RDF type for
    * @return {string} - The URI of the likely MADSRDF rdf type
    */
    returnMARCKey: async function(uri){
      uri=uri.trim()

      // marc keys don't exist on the RWO so if they are asking for a RWO switch it to a auth
      uri = uri.replace('/rwo/agents/','/authorities/names/')


      let uriToLookFor = uri

      // just clean up the URI a little we are probably asking for a id.loc.gov authority url
      if (uri.indexOf('id.loc.gov')>-1){

        // most uris in the id.loc.gov dataset do not have https in the data uris
        uriToLookFor = uriToLookFor.replace('https://','http://')

        // remove any prefixes being used for the acutall URI
        uriToLookFor = uriToLookFor.replace(/https:\/\/preprod[-0-9]*\.id/i,'http://id')
        uriToLookFor = uriToLookFor.replace(/http:\/\/preprod[-0-9]*\.id/i,'http://id')

        uriToLookFor = uriToLookFor.replace('.madsrdf_raw.jsonld','')

        // any trailing slashers
        if (uri[uri.length-1] === '/'){
          uri = uri.slice(0,-2)
        }

        uri=uri.replace('.html','.json')

        // add in the filetype for the request if not yet
        if (uri.indexOf('.json')===-1){
          uri=uri+'.json'
        }
      }

      let data = await this.fetchSimpleLookup(uri,true)

      if (data && uri.indexOf('id.loc.gov')>-1){

        for (let d of data){
          // loop through the graphs
          if (d && d['@id'] && d['@id'] == uriToLookFor){
            // this is the right graph
            if (d['http://id.loc.gov/ontologies/bflc/marcKey']){
              for (let marcKey of d['http://id.loc.gov/ontologies/bflc/marcKey']){
                if (marcKey['@value'] && !marcKey['@language']){
                  return {marcKey: marcKey['@value'], uri: uriToLookFor}
                }
              }
            }
          }
        }
      }

      return false

    },


    /**
     *
     */
    buildPayload: function(url, searchVal, subjectsearch, subdivision, controller=false){
      if (!controller){
        controller = this.controllers.controllerPrimary
      }

      controller.active = true
      let payload = {
        processor: 'lcAuthorities',
        url: [url],
        searchValue: searchVal,
        subjectSearch: subjectsearch,
        subdivision: subdivision,
        signal: controller.signal, // this only really comes into play when a search takes a long time
      }

      return payload
    },

    /**
    *
    * @async
    * @param {string} searchVal - the value to search lcsh for
    * @param {string} complexVal - The orginal full string
    * @param {string} mode - the search mode LCSHNAF GEO WORKS HUBS
    * @param {string} nameSearch - what kind of name search to do
    * @param {string} extraSearchType - for entity search if it's LCSH or CYAC
    * @return {} -
    */
    subjectSearch: async function(searchVal, complexVal, complexSub, mode, extraSearchType){
      console.info("subjectSearch: ", mode)
      console.info("extraSearchType: ", extraSearchType)
      // subjectSearch: async function(searchVal, complexVal, mode){
      //encode the URLs
      searchVal = encodeURIComponent(searchVal)
      complexVal = encodeURIComponent(complexVal)

      if (this.subjectSearchActive){
        for (let controller in this.controllers){
          if (this.controllers[controller].active){
            this.controllers[controller].abort()
            this.controllers[controller] = new AbortController()
            this.controllers[controller].active = false
          }
        }
      }

      const numResultsNames = usePreferenceStore().returnValue('--b-edit-complex-number-names')
      const numResultsComplex = usePreferenceStore().returnValue('--b-edit-complex-number-complex')
      const numResultsSimple = usePreferenceStore().returnValue('--b-edit-complex-number-simple')
      const numResultsCyac = usePreferenceStore().returnValue('--b-edit-complex-number-cyac')


      this.subjectSearchActive = true
      const nameUrls = useConfigStore().lookupConfig['http://preprod.id.loc.gov/authorities/names'].modes[0]
      let namesUrl = nameUrls['NAF Auth Names'].url.replace('<QUERY>',searchVal).replace('&count=30','&count='+numResultsNames).replace("<OFFSET>", "1")+'&keepdiacritics=true&memberOf=http://id.loc.gov/authorities/names/collection_NamesAuthorizedHeadings&memberOf=-http://id.loc.gov/authorities/names/collection_FRBRExpression'
      let namesGeoUrl = nameUrls['NAF Geographic'].url.replace('<QUERY>',searchVal).replace('&count=30','&count='+numResultsNames).replace("<OFFSET>", "1")+'&memberOf=http://id.loc.gov/authorities/names/collection_NamesAuthorizedHeadings&rdftype=Geographic&keepdiacritics=true'
      let namesUrlSubdivision = nameUrls['NAF All'].url.replace('<QUERY>',searchVal).replace('&count=30','&count='+numResultsNames).replace("<OFFSET>", "1")+'&keepdiacritics=true&memberOf=http://id.loc.gov/authorities/subjects/collection_Subdivisions'

      const subjectUrls = useConfigStore().lookupConfig['http://id.loc.gov/authorities/subjects'].modes[0]['LCSH All'].url
      let subjectUrlComplexSearchVal = subjectUrls.replace('<QUERY>',searchVal).replace('&count=25','&count='+numResultsComplex).replace("<OFFSET>", "1")+'&rdftype=ComplexType'+'&memberOf=http://id.loc.gov/authorities/subjects/collection_LCSHAuthorizedHeadings'
      let subjectUrlComplex = subjectUrls.replace('<QUERY>',complexVal).replace('&count=25','&count='+numResultsComplex).replace("<OFFSET>", "1")+'&rdftype=ComplexType'+'&memberOf=http://id.loc.gov/authorities/subjects/collection_LCSHAuthorizedHeadings'
      let subjectUrlSimple = subjectUrls.replace('<QUERY>',searchVal).replace('&count=25','&count='+numResultsSimple).replace("<OFFSET>", "1")+'&rdftype=SimpleType'+'&memberOf=http://id.loc.gov/authorities/subjects/collection_LCSHAuthorizedHeadings&memberOf=-http://id.loc.gov/authorities/subjects/collection_GenreFormSubdivisions'

      let subjectUrlSimpleSubdivison = subjectUrls.replace('<QUERY>',searchVal).replace('&count=25', '&count='+numResultsSimple).replace("<OFFSET>", "1")+'&rdftype=SimpleType&memberOf=http://id.loc.gov/authorities/subjects/collection_Subdivisions&memberOf=-http://id.loc.gov/authorities/subjects/collection_GenreFormSubdivisions'
      let subjectUrlSimpleGeoSubdivison = subjectUrls.replace('<QUERY>',searchVal).replace('&count=25','&count='+numResultsSimple).replace("<OFFSET>", "1")+'&rdftype=SimpleType&memberOf=http://id.loc.gov/authorities/subjects/collection_GeographicSubdivisions'
      // To find Complex "Use"s for simple headings
      let subjectUrlSimpleComplex = subjectUrls.replace('<QUERY>',complexVal).replace('&count=25','&count='+numResultsSimple).replace("<OFFSET>", "1")+'&rdftype=SimpleType'+'&memberOf=http://id.loc.gov/authorities/subjects/collection_LCSHAuthorizedHeadings'

      let subjectUrlComplexSubdivison1 = subjectUrls.replace('<QUERY>',  encodeURIComponent(complexSub[0])).replace('&count=25','&count='+numResultsComplex).replace("<OFFSET>", "1")+'&rdftype=ComplexType&memberOf=http://id.loc.gov/authorities/subjects/collection_Subdivisions'

      const hubURLs = useConfigStore().lookupConfig['https://preprod-8080.id.loc.gov/resources/hubs'].modes[0]
      let hubsUrlKeyword = hubURLs['Hubs - Keyword'].url.replace('<QUERY>',searchVal).replace('&count=25','&count='+numResultsSimple).replace("<OFFSET>", "1")
      let hubsUrlAnchored = hubURLs['Hubs - Left Anchored'].url.replace('<QUERY>',searchVal).replace('&count=25','&count='+numResultsSimple).replace("<OFFSET>", "1")

      const cyacURLs = useConfigStore().lookupConfig['http://id.loc.gov/authorities/childrensSubjects'].modes[0]['LCSHAC All'].url
      let childrenSubject = cyacURLs.replace('<QUERY>',searchVal).replace('&count=25','&count='+numResultsCyac).replace("<OFFSET>", "1")+'&memberOf=-http://id.loc.gov/authorities/subjects/collection_Subdivisions'
      let childrenSubjectComplex = cyacURLs.replace('<QUERY>',searchVal).replace('&count=25','&count='+numResultsCyac).replace("<OFFSET>", "1")+'&rdftype=ComplexType'
      let childrenSubjectSubdivision = cyacURLs.replace('<QUERY>',searchVal).replace('&count=25','&count=4').replace("<OFFSET>", "1")+'&memberOf=http://id.loc.gov/authorities/subjects/collection_Subdivisions&memberOf=-http://id.loc.gov/authorities/subjects/collection_GenreFormSubdivisions'

      let searchValHierarchicalGeographic = searchVal.replaceAll('‑','-') //.split(' ').join('--')
      let geoUrls = useConfigStore().lookupConfig['HierarchicalGeographic'].modes[0]
      let subjectUrlHierarchicalGeographic = geoUrls['All'].url.replace('<QUERY>',searchValHierarchicalGeographic).replace('&count=25','&count='+numResultsComplex).replace("<OFFSET>", "1")
      let subjectGeoCombined = geoUrls['GEO Combined'].url.replace('<QUERY>',searchValHierarchicalGeographic).replace('&count=25','&count='+numResultsNames).replace("<OFFSET>", "1") + "&memberOf=http://id.loc.gov/authorities/subjects/collection_Subdivisions"


      const exactUri = 'https://preprod-8080.id.loc.gov/authorities/<SCHEME>/label/' + searchVal
      let exactName = exactUri.replace('<SCHEME>', 'names')
      let exactSubject = exactUri.replace('<SCHEME>', 'subjects')

      const conceptURLs = useConfigStore().lookupConfig['http://id.loc.gov/authorities/subjects'].modes[0]['ENTITIES'].url
      let subjectEntitiesUrl = conceptURLs.replace('<QUERY>',searchVal).replace('&count=25','&count=50').replace("<OFFSET>", "1")
      let subjectEntitiesSimpleSupplementUrl= conceptURLs.replace('<QUERY>', searchVal).replace('&count=25','&count='+numResultsSimple).replace("<OFFSET>", "1").replace("/entities/", "/authorities/") + '&rdftype=SimpleType&memberOf=http://id.loc.gov/authorities/subjects/collection_LCSHAuthorizedHeadings'
      let subjectEntitiesComplexSupplementUrl= conceptURLs.replace('<QUERY>', searchVal).replace('&count=25','&count='+numResultsComplex).replace("<OFFSET>", "1").replace("/entities/", "/authorities/") + '&rdftype=ComplexType&memberOf=http://id.loc.gov/authorities/subjects/collection_LCSHAuthorizedHeadings'

      const cyacConceptUrls = useConfigStore().lookupConfig['http://id.loc.gov/authorities/subjects'].modes[0]['ENTITIES-CYAC'].url
      let cyacEntitiesUrl = cyacConceptUrls.replace('<QUERY>',searchVal).replace('&count=25','&count=50').replace("<OFFSET>", "1")
      let cyacEntitiesSimpleSupplementUrl = cyacConceptUrls.replace('<QUERY>', searchVal).replace('&count=25','&count='+numResultsSimple).replace("<OFFSET>", "1").replace("/entities/", "/authorities/") + '&rdftype=SimpleType'
      let cyacEntitiesComplexSupplementUrl = cyacConceptUrls.replace('<QUERY>', searchVal).replace('&count=25','&count='+numResultsComplex).replace("<OFFSET>", "1").replace("/entities/", "/authorities/") + '&rdftype=ComplexType'

      if (mode == 'GEO'){
        subjectUrlHierarchicalGeographic = subjectUrlHierarchicalGeographic.replace('&count=4','&count=12').replace("<OFFSET>", "1")
      }

      searchVal = decodeURIComponent(searchVal)
      complexVal = decodeURIComponent(complexVal)

      // let searchPayloadNames = this.buildPayload(namesUrl, searchVal, true, false, this.controllers.controllerNames.signal)
      // let searchPayloadNamesGeo = this.buildPayload(namesGeoUrl, searchVal, true, false, this.controllers.controllerNamesGeo.signal)
      // let searchPayloadNamesSubdivision = this.buildPayload(namesUrlSubdivision, searchVal, true, true, this.controllers.controllerNamesSubdivision.signal)
      // let searchPayloadSubjectsSimple = this.buildPayload(subjectUrlSimple, searchVal, true, false, this.controllers.controllerSubjectsSimple.signal)
      // let searchPayloadSubjectsSimpleSubdivision = this.buildPayload(subjectUrlSimpleSubdivison, searchVal, true, true, this.controllers.controllerPayloadSubjectsSimpleSubdivision.signal)
      // let searchPayloadHierarchicalGeographic = this.buildPayload(subjectUrlHierarchicalGeographic, searchVal, true, false, this.controllers.controllerHierarchicalGeographic.signal)
      // let searchPayloadSubjectsSimpleComplex = this.buildPayload(subjectUrlSimpleComplex, searchVal, true, false, this.controllers.controllerSubjectsSimpleComplex.signal)
      // let searchPayloadSubjectsSimpleGeoSubdivision = this.buildPayload(subjectUrlSimpleGeoSubdivison, searchVal, true, true, this.controllers.controllerPayloadSubjectsSimpleSubdivision.signal)
      // let searchPayloadSubjectsComplexSubdivision1 = this.buildPayload(subjectUrlComplexSubdivison1, searchVal, true, true, this.controllers.controllerPayloadSubjectsSimpleSubdivision.signal)
      // let searchPayloadChildrenSubjects = this.buildPayload(childrenSubject, searchVal, true, false, this.controllers.controllerSubjectsSimple.signal)
      // let searchPayloadChildrenSubjectsComplex = this.buildPayload(childrenSubjectComplex, searchVal, true, false, this.controllers.controllerSubjectsSimpleComplex.signal)
      // let searchPayloadChildrenSubjectsSubdivision = this.buildPayload(childrenSubjectSubdivision, searchVal, true, true, this.controllers.controllerPayloadSubjectsSimpleSubdivision.signal)
      // let searchPayloadHubsAnchored = this.buildPayload(hubsUrlAnchored, searchVal, true, false, this.controllers.controllerHubsAnchored.signal)
      // let searchPayloadHubsKeyword = this.buildPayload(hubsUrlKeyword, searchVal, true, false, this.controllers.controllerHubsKeyword.signal)
      // let searchPayloadEntities = this.buildPayload(subjectEntitiesUrl, searchVal, true, false, this.controllers.controllerSubjectsSimple.signal)
      // let searchPayloadEntitiesSimpleSupplement = this.buildPayload(subjectEntitiesSimpleSupplementUrl, searchVal, true, false, this.controllers.controllerHubsKeyword.signal)
      // let searchPayloadEntitiesComplexSupplement = this.buildPayload(subjectEntitiesComplexSupplementUrl, searchVal, true, false, this.controllers.controllerSubjectsSimpleComplex.signal)
      // let searchPayloadCyacEntities = this.buildPayload(cyacEntitiesUrl, searchVal, true, false, this.controllers.controllerSubjectsSimple.signal)
      // let searchPayloadCyacEntitiesSimpleSupplement = this.buildPayload(cyacEntitiesSimpleSupplementUrl, searchVal, true, false, this.controllers.controllerHubsKeyword.signal)
      // let searchPayloadCyacEntitiesComplexSupplement = this.buildPayload(cyacEntitiesComplexSupplementUrl, searchVal, true, false, this.controllers.controllerSubjectsSimpleComplex.signal)
      // let searchPayloadSubjectsComplexSearchVal = this.buildPayload(subjectUrlComplexSearchVal, searchVal, true, false, this.controllers.controllerSubjectsSimple.signal)
      // let searchPayloadSubjectsComplex = this.buildPayload(subjectUrlComplex, searchVal, true, false, this.controllers.controllerSubjectsSimpleComplex.signal)
      // let exactPayloadName = this.buildPayload(exactName, searchVal, true, false, this.controllers.exactName.signal)
      // let exactPayloadSubject = this.buildPayload(exactSubject, searchVal, true, false, this.controllers.exactSubject.signal)

      // {
      //   processor: 'lcAuthorities',
      //  url: [url],
      //  searchValue: searchVal,
      //  subjectSearch: subjectsearch,
      //  subdivision: subdivision,
      //  signal: signal,
      // }

      // Exact Match
      let exactPayloadName    = this.buildPayload(exactName, searchVal, true, false)
      let exactPayloadSubject = this.buildPayload(exactSubject, searchVal, true, false)

      // LCSHNAF
      let searchPayloadNames                       = this.buildPayload(namesUrl, searchVal, true, false)
      let searchPayloadNamesGeo                    = this.buildPayload(namesGeoUrl, searchVal, true, false)
      let searchPayloadNamesSubdivision            = this.buildPayload(namesUrlSubdivision, searchVal, true, true)
      let searchPayloadSubjectsSimple              = this.buildPayload(subjectUrlSimple, searchVal, true, false)
      let searchPayloadSubjectsSimpleSubdivision   = this.buildPayload(subjectUrlSimpleSubdivison, searchVal, true, true)
      let searchPayloadHierarchicalGeographic      = this.buildPayload(subjectUrlHierarchicalGeographic, searchVal, true, false)
      let searchPayloadSubjectsSimpleComplex       = this.buildPayload(subjectUrlSimpleComplex, searchVal, true, false)
      let searchPayloadSubjectsComplexSearchVal    = this.buildPayload(subjectUrlComplexSearchVal, searchVal, true, false, this.controllers.controllerSecondary)
      let searchPayloadSubjectsComplex             = this.buildPayload(subjectUrlComplex, searchVal, true, false, this.controllers.controllerSecondary)
      let searchPayloadSubjectsComplexSubdivision1 = this.buildPayload(subjectUrlComplexSubdivison1, searchVal, true, true, this.controllers.controllerMisc)

      // CYAC
      let searchPayloadChildrenSubjects            = this.buildPayload(childrenSubject, searchVal, true, false)
      let searchPayloadChildrenSubjectsComplex     = this.buildPayload(childrenSubjectComplex, searchVal, true, false)
      let searchPayloadChildrenSubjectsSubdivision = this.buildPayload(childrenSubjectSubdivision, searchVal, true, true)

      // GEO
      let searchPayloadSubjectsSimpleGeoSubdivision = this.buildPayload(subjectUrlSimpleGeoSubdivison, searchVal, true, true)
      let searchPayloadGeoCombined = this.buildPayload(subjectGeoCombined, searchVal, true, true)

      // Hubs
      let searchPayloadHubsAnchored = this.buildPayload(hubsUrlAnchored, searchVal, true, false)
      let searchPayloadHubsKeyword  = this.buildPayload(hubsUrlKeyword, searchVal, true, false)

      // Entities
      let searchPayloadEntities                       = this.buildPayload(subjectEntitiesUrl, searchVal, true, false)
      let searchPayloadEntitiesSimpleSupplement       = this.buildPayload(subjectEntitiesSimpleSupplementUrl, searchVal, true, false)
      let searchPayloadEntitiesComplexSupplement      = this.buildPayload(subjectEntitiesComplexSupplementUrl, searchVal, true, false)
      let searchPayloadCyacEntities                   = this.buildPayload(cyacEntitiesUrl, searchVal, true, false)
      let searchPayloadCyacEntitiesSimpleSupplement   = this.buildPayload(cyacEntitiesSimpleSupplementUrl, searchVal, true, false)
      let searchPayloadCyacEntitiesComplexSupplement  = this.buildPayload(cyacEntitiesComplexSupplementUrl, searchVal, true, false)



      let resultsNames =[]
      let resultsNamesGeo =[]
      let resultsNamesSubdivision =[]
      let resultsSubjectsSimple=[]
      let resultsSubjectsSimpleComplex=[]
      let resultsPayloadSubjectsSimpleSubdivision=[]
      let resultsSubjectsComplexSubdivision1=[]
      let resultsSubjectsComplex=[]
      let resultsSubjectsComplexSearchVal=[]
      let resultsHierarchicalGeographic=[]
      let resultsHubsAnchored=[]
      let resultsHubsKeyword=[]
      let resultsChildrenSubjects = []
      let resultsChildrenSubjectsComplex = []
      let resultsChildrenSubjectsSubdivisions = []
      let resultsExactName = []
      let resultsExactSubject = []

      let resultsEntities = []
      let resultsEntitiesSimpleSupplement = []
      let resultsEntitiesComplexSupplement = []
      let resultsEntitiesCyac = []
      let resultsEntitiesCyacSimpleSupplement = []
      let resultsEntitiesCyacComplexSupplement = []
      let resultsGeoCombined = []

      if (mode == "LCSHNAF"){
        [resultsNames, resultsNamesGeo, resultsNamesSubdivision, resultsSubjectsSimple, resultsPayloadSubjectsSimpleSubdivision, resultsHierarchicalGeographic, resultsSubjectsSimpleComplex, resultsExactName, resultsExactSubject] = await Promise.all([
            this.searchComplex(searchPayloadNames),
            this.searchComplex(searchPayloadNamesGeo),
            this.searchComplex(searchPayloadNamesSubdivision),
            this.searchComplex(searchPayloadSubjectsSimple),
            this.searchComplex(searchPayloadSubjectsSimpleSubdivision),
            this.searchComplex(searchPayloadHierarchicalGeographic),
            this.searchComplex(searchPayloadSubjectsSimpleComplex),
            this.searchExact(exactPayloadName),
            this.searchExact(exactPayloadSubject),

        ]);

        // break out the complex searches because they can take a while and slow down all results
        if (searchPayloadSubjectsComplex.searchValue != searchPayloadSubjectsComplexSearchVal.searchValue){
          [resultsSubjectsComplex, resultsSubjectsComplexSearchVal] = await Promise.all([
              this.searchComplex(searchPayloadSubjectsComplex, false),
              this.searchComplex(searchPayloadSubjectsComplexSearchVal, false),
          ]);
        } else {
          [resultsSubjectsComplex] = await Promise.all([
              this.searchComplex(searchPayloadSubjectsComplex, false),
          ]);
        }

        if (complexSub[0]){
          [resultsSubjectsComplexSubdivision1] = await Promise.all([
              this.searchComplex(searchPayloadSubjectsComplexSubdivision1),
          ]);
        }

      } else if (mode == "CHILD"){
        [resultsNames, resultsNamesGeo, resultsNamesSubdivision, resultsChildrenSubjects, resultsChildrenSubjectsComplex, resultsChildrenSubjectsSubdivisions] = await Promise.all([
            this.searchComplex(searchPayloadNames),
            this.searchComplex( searchPayloadNamesGeo),
            this.searchComplex(searchPayloadNamesSubdivision),
            this.searchComplex(searchPayloadChildrenSubjects),
            this.searchComplex(searchPayloadChildrenSubjectsComplex),
            this.searchComplex(searchPayloadChildrenSubjectsSubdivision)
        ]);

      }else if (mode == "GEO"){
        // [resultsHierarchicalGeographic, resultsPayloadSubjectsSimpleSubdivision, resultsNamesSubdivision] = await Promise.all([
        [resultsGeoCombined, resultsHierarchicalGeographic] = await Promise.all([
            this.searchComplex(searchPayloadGeoCombined),
            this.searchComplex(searchPayloadHierarchicalGeographic),
            // this.searchComplex(searchPayloadSubjectsSimpleGeoSubdivision),
            // this.searchComplex(searchPayloadNamesSubdivision),
        ]);

      }else if (mode == "HUBS"){

        [resultsHubsAnchored,resultsHubsKeyword ] = await Promise.all([
            this.searchComplex(searchPayloadHubsAnchored),
            this.searchComplex(searchPayloadHubsKeyword)
        ]);

      } else if (mode == "ENTITIES"){
        // if CYAC change
        if (['child', 'cyac'].includes(extraSearchType)){
          [resultsEntitiesCyac, resultsEntitiesCyacSimpleSupplement, resultsEntitiesCyacComplexSupplement] = await Promise.all([
            this.searchComplex(searchPayloadCyacEntities),
            this.searchComplex(searchPayloadCyacEntitiesSimpleSupplement),
            this.searchComplex(searchPayloadCyacEntitiesComplexSupplement)
          ])
        } else {
          [resultsEntities, resultsEntitiesSimpleSupplement, resultsEntitiesComplexSupplement] = await Promise.all([
              this.searchComplex(searchPayloadEntities),
              this.searchComplex(searchPayloadEntitiesSimpleSupplement),
              this.searchComplex(searchPayloadEntitiesComplexSupplement),
          ]);
        }
      }

      resultsNamesSubdivision = resultsNamesSubdivision.filter((r) => {return (!r.literal)})
      resultsSubjectsSimpleComplex = resultsSubjectsSimpleComplex.filter((r) => {return (!r.literal)})

      let resultList = [
        resultsNames,
        resultsNamesGeo,
        // resultsSubjectsSimple,
        // resultsSubjectsSimpleComplex,
        // resultsPayloadSubjectsSimpleSubdivision,
        resultsSubjectsComplexSubdivision1,
        resultsSubjectsComplex,
        resultsSubjectsComplexSearchVal,
        resultsGeoCombined,
        resultsHierarchicalGeographic,
        resultsHubsAnchored,
        resultsHubsKeyword,
        // resultsChildrenSubjects,
        resultsChildrenSubjectsComplex ,
        resultsChildrenSubjectsSubdivisions ,
        resultsExactName ,
        resultsExactSubject,
        resultsEntities ,
        resultsEntitiesSimpleSupplement ,
        resultsEntitiesComplexSupplement ,
        resultsEntitiesCyac ,
        resultsEntitiesCyacSimpleSupplement ,
        resultsEntitiesCyacComplexSupplement ,
      ]
      // drop literal values
      for (let result of resultList){
        if (result && result.length > 0){
          result.pop()
        }
      }

      let newresultsHierarchicalGeographic = []
      for (let x of resultsHierarchicalGeographic){
        if (!x.literal){
          newresultsHierarchicalGeographic.push(x)
        }
      }
      resultsHierarchicalGeographic = newresultsHierarchicalGeographic


      if (mode == "HUBS"){
        // over write the subjects if we are doing a work search
        resultsSubjectsSimple = resultsHubsAnchored
        resultsSubjectsComplex = resultsHubsKeyword
      }

      //determine position of search and set results accordingly
      let searchPieces = complexVal.split("--")
      if (searchVal.includes("--")){
        let valPieces = searchVal.split("--")
        let firstMatch = searchPieces.indexOf(valPieces[0])
        searchPieces.splice(firstMatch, valPieces.length, searchVal)
      }

      searchPieces = searchPieces.map(sp => sp.replace("‑", "-"))
      let pos = searchPieces.indexOf(searchVal)

      if (resultsExactName && resultsExactName.length > 0){
        resultsExactName = resultsExactName.filter((term) =>  Object.keys(term).includes("suggestLabel") )
      }
      if (resultsExactSubject && resultsExactSubject.length > 0){
        resultsExactSubject = resultsExactSubject.filter((term) =>  Object.keys(term).includes("suggestLabel") )
      }

      let exact = []

      // Limit the exact results based on position in the heading. If pos >=1, the term needs to be a Subdivision
      for (let sub of resultsExactSubject){
        let collections = sub.collections
        let isSubd = collections.map(c => c.includes("Subdivisions")).some(v => v == true)
        if (pos == 0 && !isSubd){
          exact.push(sub)
        } else if (pos != 0 && isSubd){
          exact.push(sub)
        }
      }
      for (let sub of resultsExactName){
        let collections = sub.collections
        let isSubd = collections.map(c => c.includes("Subdivisions")).some(v => v == true)
        if (pos == 0 && !isSubd){
          exact.push(sub)
        } else if (pos != 0 && isSubd){
          exact.push(sub)
        }
      }

      if (pos == 0){
        resultsSubjectsComplex = resultsSubjectsComplex.concat(resultsSubjectsComplexSearchVal.filter((item) => !resultsSubjectsComplex.some((o) => o.label == item.label))) //dedupe
      }


      let complexHeadings = resultsSubjectsComplex
      if (pos > 0){
        complexHeadings = resultsSubjectsComplex.concat(resultsSubjectsComplexSubdivision1)
      }

      if (complexVal.includes("--")){
        resultsSubjectsSimple = resultsSubjectsSimpleComplex.concat(resultsSubjectsSimple)
        resultsPayloadSubjectsSimpleSubdivision = resultsSubjectsSimpleComplex.concat(resultsPayloadSubjectsSimpleSubdivision)
      }

      let combinedEntites = resultsEntities.concat(resultsEntitiesSimpleSupplement).concat(resultsEntitiesComplexSupplement).filter((term) => !term.literal)
      combinedEntites.sort((a,b) => a.suggestLabel.localeCompare(b.suggestLabel))

      let combinedCyacEntities = resultsEntitiesCyac.concat(resultsEntitiesCyacSimpleSupplement).concat(resultsEntitiesCyacComplexSupplement).filter((term) => !term.literal)
      combinedCyacEntities.sort((a,b) => a.suggestLabel.localeCompare(b.suggestLabel))

      console.info("extraSearchType: ", extraSearchType)
      console.info("resultsEntitiesCyac: ", resultsEntitiesCyac)
      console.info("resultsEntitiesCyacSimpleSupplement: ", resultsEntitiesCyacSimpleSupplement)
      console.info("resultsEntitiesCyacComplexSupplement: ", resultsEntitiesCyacComplexSupplement)

      if (mode == 'GEO'){
        resultsPayloadSubjectsSimpleSubdivision = resultsGeoCombined
      }

      let results = {
        'subjectsSimple': pos == 0 ? resultsSubjectsSimple : resultsPayloadSubjectsSimpleSubdivision,
        'subjectsComplex': complexHeadings,
        // 'names': pos == 0 ? resultsNames.concat(resultsNamesGeo).sort((a,b) => a.suggestLabel.toLowerCase() > b.suggestLabel.toLowerCase() ? 1 : a.suggestLabel.toLowerCase() < b.suggestLabel.toLowerCase() ? -1 : 1) : resultsNamesSubdivision,
        'names': pos == 0 ? resultsNames.concat(resultsNamesGeo.filter((item) => !resultsNames.some((o) => o.label == item.label))).sort((a,b) => a.suggestLabel.toLowerCase() > b.suggestLabel.toLowerCase() ? 1 : a.suggestLabel.toLowerCase() < b.suggestLabel.toLowerCase() ? -1 : 1) : resultsNamesSubdivision,
        'hierarchicalGeographic': (mode !== 'GEO') ? [] : resultsHierarchicalGeographic,
        'subjectsChildren': pos == 0 ? resultsChildrenSubjects : resultsChildrenSubjectsSubdivisions,
        'subjectsChildrenComplex': resultsChildrenSubjectsComplex,
        'exact': exact,
        'entities': ['child', 'cyac'].includes(extraSearchType) ? combinedCyacEntities : combinedEntites,
      }

      console.info("results: ", JSON.parse(JSON.stringify(results)))

      this.subjectSearchActive = false

      return results
    },

    /**
    * Send the UNPOSTED record to the back end
    * @async
    * @param {string} xml - the XML from the export process
    * @param {string} eId - the editor id
    * @return {void} -
    */

    saveRecord: async function(xml, eId, forceProd=false){
      const putMethod = {
        method: 'PUT', // Method itself
        headers: {
          'Content-type': 'application/xml', // Indicates the content
          ...getAuthHeaders()
        },
        signal: AbortSignal.timeout(10000),  // add a timeout
        body: xml // We send data in JSON format
      }
      // console.log(putMethod)
      let url = useConfigStore().returnUrls.ldpjs +'ldp/' + eId
      if (forceProd){
        url = url.replace("/api-staging/", "/api-production/")
      }

      // return false

      let saved = false

      await fetch(url, putMethod)
        .then(async (response) => {
          const responseText = await response.text()
          if (!response.ok) {
            throw new Error(`HTTP ${response.status} ${response.statusText}${responseText ? ` — ${responseText}` : ''}`)
          }
          saved = true
        })
        .catch((err) => {
          console.log(err, " => ", url)
          let reason
          if (err && err.name === 'TimeoutError') {
            reason = `Request timed out after 3s.`
          } else if (err && err.name === 'AbortError') {
            reason = `Request was aborted.`
          } else if (err instanceof TypeError) {
            // fetch throws TypeError for network failures / CORS / DNS / offline
            reason = `Network error — could not reach the server. ${err.message}`
          } else if (err && err.message) {
            reason = err.message
          } else {
            reason = String(err)
          }
          alert(`Error: Could not save the record!\n\nURL: ${url}\nReason: ${reason}`)
          saved = false
        }) // Do something with the error

        return saved
    },

    /**
    * Retrive the UNPOSTED record from the back end
    * @async
    * @param {string} xml - the XML from the export process
    * @param {string} eId - the editor id
    * @return {void} -
    */
    loadSavedRecord: async function(id) {
       let url = useConfigStore().returnUrls.ldpjs +'ldp/' + id

       // let options = {}
       // if (json){
       //   options = {headers: {'Content-Type': 'application/json', 'Accept': 'application/json'}, mode: "cors"}
       // }
       // console.log('options:',options)
       try{
         let response = await fetch(url, { headers: getAuthHeaders() });
         let data =  await response.text()
         return  data;

       }catch(err){
         //alert("There was an error retriving the record from:",url)
         console.error(err);

         // Handle errors here
       }
     },

     deleteMyRecord: async function(user, id, loc){
      let utilUrl = useConfigStore().returnUrls.util

      let url = `${utilUrl}delete/${loc}/${user}/${id}`

      let resp =  await fetch(url, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        },
        body: ""
      });

      return resp
     },

     getMLCNumber: async function(size){
      let url = useConfigStore().returnUrls.folioMLCEndpoint + `?sequence=mlc${size}`
      let r = await fetch(url, { headers: getAuthHeaders() })
      r = await r.json()
      // let r = {
      //     "generator": "mlc_2026",
      //     "sequence": "mlcm",
      //     "status": "OK",
      //     "nextValue": "MLCM 2026/00156"
      // }
      // alert("Remove test response")



      if (r && r.nextValue){
        return r.nextValue
      }
      return false
     },

     /**
      * Given a subject/genreForm URI from id.loc.gov, fetches the madsrdf_raw.xml
      * and extracts the madsrdf:classification resource URI.
      * If no classification is found directly, follows the first componentList entry and retries.
      * @param {string} uri - e.g. "http://id.loc.gov/authorities/subjects/sh85072708"
      * @return {string|null} - the classification resource URI or null
      */
     getSubjectClassification: async function(uri){
      if (!uri) return null

      let url = uri.replace('http://', 'https://') + '.madsrdf_raw.xml'

      try {
        let response = await fetch(url)
        if (!response.ok) return null
        let xmlText = await response.text()
        let parser = new DOMParser()
        let doc = parser.parseFromString(xmlText, 'application/xml')

        // extract classification from a parsed XML doc
        // handles both rdf:resource attribute and literal lcc:ClassNumber > madsrdf:code
        let extractClassification = function(xmlDoc){
          let classification = xmlDoc.getElementsByTagNameNS('http://www.loc.gov/mads/rdf/v1#', 'classification')
          if (classification.length > 0){
            let resource = classification[0].getAttributeNS('http://www.w3.org/1999/02/22-rdf-syntax-ns#', 'resource')
            if (resource) return resource.split('/').pop()
            // check for literal lcc:ClassNumber > madsrdf:code
            let code = classification[0].getElementsByTagNameNS('http://www.loc.gov/mads/rdf/v1#', 'code')
            if (code.length > 0 && code[0].textContent){
              return code[0].textContent.trim()
            }
          }
          return null
        }

        // look for madsrdf:classification
        let result = extractClassification(doc)
        if (result) return result

        // no classification, check componentList and follow the first entry
        let componentList = doc.getElementsByTagNameNS('http://www.loc.gov/mads/rdf/v1#', 'componentList')
        if (componentList.length > 0){
          let firstChild = componentList[0].firstElementChild
          if (firstChild){
            let about = firstChild.getAttributeNS('http://www.w3.org/1999/02/22-rdf-syntax-ns#', 'about')
            if (about){
              // follow the first component's URI
              let url2 = about.replace('http://', 'https://') + '.madsrdf_raw.xml'
              let response2 = await fetch(url2)
              if (!response2.ok) return null
              let xmlText2 = await response2.text()
              let doc2 = parser.parseFromString(xmlText2, 'application/xml')
              let result2 = extractClassification(doc2)
              if (result2) return result2
            }
          }
        }

        return null
      } catch(e) {
        console.error('Error fetching subject classification:', e)
        return null
      }
     },

     searchSavedRecords: async function(search, allRecords){
      let utilUrl = useConfigStore().returnUrls.util
      let utilPath = useConfigStore().returnUrls.env

      let url
      if (search){
        url = `${utilUrl}allrecords/${utilPath}/${search}`
      }else if (allRecords){
        url = `${utilUrl}allrecords/${utilPath}`
      }else{
        url = `${utilUrl}myrecords/${utilPath}`
      }
      let r = await this.fetchSimpleLookup(url)

      if (r!==false){

        let rSorted = [];
        for (let id in r) {
            rSorted.push(r[id]);
        }
        rSorted.sort(function(a, b) {
            return b.timestamp - a.timestamp ;
        });

        return rSorted

      }

      return []

  },

  /**
   * Validate a record send to backend
   */
  validate: async function(xml){
    //console.log(">> Validating", xml)

    let url = useConfigStore().returnUrls.validate

    const rawResponse = await fetch(url, {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      //signal: AbortSignal.timeout(5000),
      body: JSON.stringify({rdfxml: xml})
    });

    const content = await rawResponse.json();

    return content
  },

  /**
   * Validate a record send to backend
   */
  validateNar: async function(xml){
    //console.log(">> Validating", xml)

    let url = useConfigStore().returnUrls.validate

    // only on the test DB right now
    if (url.endsWith('/prod') || url.endsWith('/prod/') ){
      url = url.replace('/prod', '/stage')
    }else if (!url.endsWith('/stage')){
      url += '/stage'
    }
    // await new Promise(r => setTimeout(r, 2000));

    const rawResponse = await fetch(url, {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      //signal: AbortSignal.timeout(5000),
      body: JSON.stringify({rdfxml: xml})
    });

    const content = await rawResponse.json();

		// let content = {
		// 	status: {"status": "error","server": 'http://ssss.s.s.s.s.s.', "message": '200' },
		// 	// validation: [{"level": "SUCCESS", "message": "No issues found."}]
    //   validation: [{"level": "ERROR", "message": "Something when wrong: some problems have occurred."}]
		// }





    return content
  },



  worldCatSearch: async function(query, index, type, offset, limit, marc=false){
    // consonsole.info("useConfigStore().returnUrls >>", useConfigStore().returnUrls)
    let baseUrl = useConfigStore().returnUrls.worldCat

    let url = baseUrl + "search/"

    const rawResponse = await fetch(url, {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({
        query: query,
        index: index,
        type: type,
        offset: offset,
        limit: limit,
        marc: marc
      })
    })

    return rawResponse.json()

  },




  /**
  * Publish the NAR
  * @async
  * @param {string} xml - The xml string
  * @return {obj} - {status:false, msg: ""}
  */

  publishNar: async function(xml){

    let cataloger = usePreferenceStore().ssoUser.email.split('@')[0]
    let url = useConfigStore().returnUrls.publishNar
    let uuid = translator.toUUID(translator.new())

    const rawResponse = await fetch(url, {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'X-Cat-Id': cataloger + "@loc.gov",
        ...getAuthHeaders()
      },
      body: JSON.stringify({marcxml:xml})
    });
    const content = await rawResponse.json();

    // console.log(content);

    if (content && content.publish && content.publish.status && content.publish.status == 'published'){
      return {status:true, postLocation: (content.postLocation) ? content.postLocation : null, details: (content.publish.details) ? content.publish.details : null }
    }else{
      // alert("Did not post, please report this error--" + JSON.stringify(content.publish,null,2))
      return {status:false, postLocation: (content.postLocation) ? content.postLocation : null, msg: JSON.stringify(content.publish,null,2), msgObj: content.publish}
    }
  },

  /**
   * Send copy cat record to ID
   *
   * @param {obj} xml - the MARC/XML for the record to be added
   *
   * @return {obj} - {status: "", data: ""}
   */
  addCopyCat: async function(xml){
    let url = useConfigStore().returnUrls.copyCatUpload
    const rawResponse = await fetch(url, {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({marcxml:xml})
    });

    const content = await rawResponse.json();

    return content

  },

  /**
  * Send the record
  * @async
  * @param {string} xml - The xml string
  * @param {string} eid - the e12345678 number
  * @param {obj} activeProfile - the activeProfile we're posting
  * @return {obj} - {status:false, msg: ""}
  */

  publish: async function(xml,eid,activeProfile){
    // console.log("activeProfile",activeProfile)
    let postingHub = false

    // check if we are posting a HUB if so set that flag
    // activeProfile is not required but if it is check
    if (activeProfile){
      if (activeProfile.id && activeProfile.id === 'Hub'){
        postingHub = true
      }
    }

    let url = useConfigStore().returnUrls.publish

    // in local dev there is no real MarkLogic to post into, so ask the developer which
    // outcome they want to test and fake the matching response from the backend
    if (useConfigStore().returnUrls.devFakePosting){
      if (window.confirm("DEV MODE: posting does not really happen in this environment.\n\nPress OK to fake a SUCCESSFUL post, Cancel to fake a FAILED post.")){
        return {status:true, postLocation: null}
      }else{
        return {status:false, postLocation: null, msg: JSON.stringify({status:'error', server: url, message: 'Faked post failure (dev mode)'},null,2)}
      }
    }

    let uuid = translator.toUUID(translator.new())


    const rawResponse = await fetch(url, {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({name: uuid, rdfxml:xml, eid: eid, hub:postingHub})
    });
    const content = await rawResponse.json();

    // console.log(content);

    if (content && content.publish && content.publish.status && content.publish.status == 'published'){

      return {status:true, postLocation: (content.postLocation) ? content.postLocation : null }

    }else{

      // alert("Did not post, please report this error--" + JSON.stringify(content.publish,null,2))
      return {status:false, postLocation: (content.postLocation) ? content.postLocation : null, msg: JSON.stringify(content.publish,null,2)}
    }
  },


  /**
  * Send off a rdf bibframe xml files in the format <rdf:RDF><bf:Work/><bf:Instance/>...etc...</rdf:RDF>
  * @async
  * @param {string} xml - The xml string
  * @param {boolean} html - return the response as HTML
  * @param {boolean} multi - if there are multiple instances
  * @return {string} - the MARC in XML response
  */
  marcPreview: async function(xml, html=false, multi=false){
    if (!xml){
      return ""
    }

    let url = useConfigStore().returnUrls.util + 'marcpreview'
    if (html) {
      url = url + '/html'
    } else {
      url = url + '/text'
    }
    let content = []

    if (!multi){
      const rawResponse = await fetch(url, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({rdfxml:xml})
      });
      content.push(await rawResponse.json())
      // content = await rawResponse.json()
    } else {
      for (let record of xml){
        const rawResponse = await fetch(url, {
          method: 'POST',
          headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({rdfxml:record})
        });
        let resp = await rawResponse.json()
        content.push(resp)

      }
    }

    return content
  },


    /**
    * A result from searching ID by LCCN
    * @typedef {lccnSearchResult} lccnSearchResult
    * @property {string} lccn - the lccn searched
    * @property {string} label - the label to display in a search result
    * @property {string} bfdbURL - the http url to the bfdb url\
    * @property {string} idURL - the http url to the id.loc.gov page for instance
    * @property {string} bfdbPackageURL - the http url to the data package for this instance
    */

    /**
    * Looks for instances by LCCN against ID, returns into for them to be displayed and load the resource
    * Also takes the other identifiers the ID keyword search knows (ISBN, barcode) and a FOLIO UUID
    * @param {string} lccn - the lccn to search for
    * @return {array} - An array of {@link lccnSearchResult} results
    */
    searchInstanceByLCCN: async function(lccn){
      lccn = lccn.replaceAll(' ','')

      // a FOLIO UUID is only found when it is asked for with the "folio:" prefix
      const folioUuid = utilsMisc.returnFolioUuid(lccn)
      if (folioUuid){
        lccn = 'folio:' + folioUuid
      }

      // ID needs the lccn to have a space between letters and the numbers
      // If there isn't one, make the adjustment
      const re = /^[a-z]{2}/g          // not sure if it's only every 2 characters
      const found = lccn.match(re)
      if (!folioUuid && found != null && !lccn.startsWith('in')){ // records originating FOLIO and Marva have IDs starting `in`, allow searching on those IDs
        lccn = lccn.slice(0,2) + " " + lccn.slice(2)
      }

      try{
        let req = await fetch(useConfigStore().returnUrls.id + `resources/instances/suggest2?q=${lccn}&searchtype=keyword&nocache=${Date.now()}` )
        let results = await req.json()

        let returnVal = []

        for (let r of results.hits){

          let bfdbPackageURL = useConfigStore().returnUrls.bfdb + r.uri.split('id.loc.gov/')[1] + '.convertedit-pkg.xml'

          if (useConfigStore().returnUrls.publicEndpoints){
            bfdbPackageURL = useConfigStore().returnUrls.id + r.uri.split('id.loc.gov/')[1] + '.cbd.rdf'
          }

          returnVal.push({
            lccn: lccn,
            label: r.aLabel,
            bfdbURL: useConfigStore().returnUrls.bfdb + r.uri.split('id.loc.gov/')[1],
            idURL: useConfigStore().returnUrls.id + r.uri.split('id.loc.gov/')[1],
            bfdbPackageURL: bfdbPackageURL
          })

        }


        return returnVal


      }catch{
        return ["Error searching LCCN"]
      }

    },

    /**
    * Request string transliteration via the backend scriptshifter API
    * @async
    * @param {string} lang - The scriptshifter language code
    * @param {string} text - The string to send to scriptshifter
    * @param {boolean} capitalize - ask to caplitalize all the words
    * @param {string} t_dir - s2r or r2s, not both directions are supported for all languages
    * @return {object|false} - the response from the service
    */
    scriptShifterRequestTrans: async function(lang,text,capitalize,t_dir){
      let url = useConfigStore().returnUrls.scriptshifter + 'trans'

      let r = await fetch(url, {
        method: 'POST',
        headers: {
          'Accept': 'application/json, text/plain, */*',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          lang: lang,
          text:text,
          capitalize:capitalize,
          t_dir:t_dir
        })

      })

      let results =  await r.text()
      if (r.status !== 200){
        alert(results)
        return false
      }else{

        results = JSON.parse(results)

        // capitalize the first char if that preference is set true
        if (results.output){
          if (usePreferenceStore().returnValue('--b-scriptshifter-capitalize-first-letter')){
            results.output = results.output.charAt(0).toUpperCase() + results.output.slice(1);
          }
        }
        return results
      }


    },


    /**
    * Do Shelflisting search against BFDB
    *
    * @param {string} search - the call number to search for
    * @param {details} contributor - the data for contributor, title, subject, and date
    * @param {string} dir - asc or desc
    * @return {array} - results from API
    */
    searchShelfList: async function(search, details, dir){
      if (!dir){
        dir ='ascending'
      }

      let searchTerm
      if (search.startsWith('PZ')){
        searchTerm = search
      } else {
        searchTerm = search.toUpperCase()
      }
      // the browse endpoint path can be overridden per region (bibframe.org uses a different endpoint)
      let browsePath = useConfigStore().returnUrls.shelfListingPath || "lds/browse.xqy"
      let urlSearch = browsePath + "?bq=" + searchTerm +"&browse-order=" + dir + "&browse=class" + details + "&mime=json"

      // try{
        //let req = await fetch(useConfigStore().returnUrls.shelfListing + `browse/class/${dir}/${search}.json` )
        let req = await fetch(useConfigStore().returnUrls.shelfListing + urlSearch )
        let results = await req.json()

        // let results = [{"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20C66%202016", "term":"TF148 C66 2016", "frequency":"", "creator":"", "title":"Trains", "pubdate":"2016", "subject":"Railroad trains--Juvenile literature", "altsubject":"Railroad trains"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.A46%202021", "term":"TF148 .A46 2021", "frequency":"", "creator":"", "title":"Listen up!", "pubdate":"2021", "subject":"Railroad trains--Juvenile literature", "altsubject":"Trains--Ouvrages pour la jeunesse"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.A47%201983", "term":"TF148 .A47 1983", "frequency":"", "creator":"", "title":"Going on a train", "pubdate":"1983", "subject":"Railroads--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.A5%201993", "term":"TF148 .A5 1993", "frequency":"", "creator":"", "title":"Trains at work", "pubdate":"1993", "subject":"Railroads--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B24%201999", "term":"TF148 .B24 1999", "frequency":"", "creator":"", "title":"The best book of trains", "pubdate":"1999", "subject":"Railroad trains--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B26%201998", "term":"TF148 .B26 1998", "frequency":"", "creator":"", "title":"Amazing trains", "pubdate":"1998", "subject":"Railroads--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B27%201986", "term":"TF148 .B27 1986", "frequency":"", "creator":"", "title":"Trains", "pubdate":"1986", "subject":"Railroads--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B3%201949", "term":"TF148 .B3 1949", "frequency":"", "creator":"", "title":"A book of trains", "pubdate":"1949", "subject":"Railroads--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B45%201984", "term":"TF148 .B45 1984", "frequency":"", "creator":"", "title":"Amazing trains of the world", "pubdate":"1984", "subject":"Railroads--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B4594%202018", "term":"TF148 .B4594 2018", "frequency":"", "creator":"", "title":"Trains", "pubdate":"2017", "subject":"Railroad trains--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B48%201990", "term":"TF148 .B48 1990", "frequency":"", "creator":"", "title":"The train book", "pubdate":"1990", "subject":"Railroads--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B49%201998", "term":"TF148 .B49 1998", "frequency":"", "creator":"", "title":"Big book of trains", "pubdate":"1998", "subject":"Railroad trains--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B49%202016", "term":"TF148 .B49 2016", "frequency":"", "creator":"", "title":"The big book of trains", "pubdate":"2016", "subject":"Locomotives--Juvenile literature", "altsubject":"Railroad trains--Juvenile literature"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B55", "term":"TF148 .B55", "frequency":"", "creator":"", "title":"Great trains of the world", "pubdate":"1953", "subject":"Railroads--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B69%201995", "term":"TF148 .B69 1995", "frequency":"", "creator":"", "title":"Trains", "pubdate":"1995", "subject":"Railroads--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B692%202017", "term":"TF148 .B692 2017", "frequency":"", "creator":"", "title":"Trains", "pubdate":"2017", "subject":"Railroad trains--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B693%202003", "term":"TF148 .B693 2003", "frequency":"", "creator":"", "title":"Railroading", "pubdate":"2003", "subject":"Railroads--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B696%201996", "term":"TF148 .B696 1996", "frequency":"", "creator":"", "title":"Freight trains", "pubdate":"1996", "subject":"Railroads--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B7", "term":"TF148 .B7", "frequency":"", "creator":"", "title":"Richard learns about railroading", "pubdate":"1969", "subject":"Railroads--Juvenile literature", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TF148%20.B717%202016", "term":"TF148 .B717 2016", "frequency":"", "creator":"", "title":"Rolling down the Avenue", "pubdate":"2016", "subject":"Street-railroads--Juvenile literature", "altsubject":""}]
        // results = [{"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20H316%202005", "term":"TT820 H316 2005", "frequency":"", "creator":"", "title":"Decorative knitting", "pubdate":"2005", "subject":"Knitting", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20H813145%202008", "term":"TT820 H813145 2008", "frequency":"", "creator":"", "title":"Knit aid", "pubdate":"2008", "subject":"Knitting", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A115%201991", "term":"TT820 .A115 1991", "frequency":"", "creator":"", "title":"42 favorite crochet motifs", "pubdate":"1992", "subject":"Crocheting--Patterns", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A1155%202023", "term":"TT820 .A1155 2023", "frequency":"", "creator":"", "title":"60 quick crochet projects for beginners", "pubdate":"2023", "subject":"Crocheting--Patterns", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A1156%202024", "term":"TT820 .A1156 2024", "frequency":"", "creator":"", "title":"60 quick granny squares", "pubdate":"2024", "subject":"Crocheting--Patterns", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A1158%202012", "term":"TT820 .A1158 2012", "frequency":"", "creator":"", "title":"101 crochet stitch patterns & edgings", "pubdate":"2012", "subject":"Crocheting", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A116%202002", "term":"TT820 .A116 2002", "frequency":"", "creator":"", "title":"101 double-ended hook stitches", "pubdate":"2002", "subject":"Crocheting--Patterns", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A117%201996", "term":"TT820 .A117 1996", "frequency":"", "creator":"", "title":"101 fun-to-crochet projects", "pubdate":"1996", "subject":"Crocheting--Patterns", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A119%201995", "term":"TT820 .A119 1995", "frequency":"", "creator":"", "title":"150 favorite crochet designs", "pubdate":"1995", "subject":"Crocheting--Patterns", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A11912%202017", "term":"TT820 .A11912 2017", "frequency":"", "creator":"", "title":"200 fun things to crochet", "pubdate":"2017", "subject":"Crocheting--Patterns", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A11913%202017", "term":"TT820 .A11913 2017", "frequency":"", "creator":"", "title":"200 fun things to knit", "pubdate":"2017", "subject":"Knitting--Patterns", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A1194%202015", "term":"TT820 .A1194 2015", "frequency":"", "creator":"", "title":"500 crochet stitches", "pubdate":"2015", "subject":"Crocheting--Technique", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A1196%202008", "term":"TT820 .A1196 2008", "frequency":"", "creator":"", "title":"A to Z of crochet", "pubdate":"2008", "subject":"Crocheting", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A11968%202009", "term":"TT820 .A11968 2009", "frequency":"", "creator":"", "title":"A to Z of knitting", "pubdate":"2009", "subject":"Knitting--Handbooks, manuals, etc.", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A1197%202020", "term":"TT820 .A1197 2020", "frequency":"", "creator":"", "title":"A-Z of knitting", "pubdate":"2020", "subject":"Knitting", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A19", "term":"TT820 .A19", "frequency":"", "creator":"", "title":"The complete book of knitting", "pubdate":"1971", "subject":"Knitting", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A33%202019", "term":"TT820 .A33 2019", "frequency":"", "creator":"", "title":"Fair Isle mittens", "pubdate":"2019", "subject":"Crocheting", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A42%202007", "term":"TT820 .A42 2007", "frequency":"", "creator":"", "title":"The natural knitter", "pubdate":"2007", "subject":"Knitting", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A48", "term":"TT820 .A48", "frequency":"", "creator":"", "title":"Le Tricot", "pubdate":"1977", "subject":"Knitting", "altsubject":""}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=TT820%20.A5149%202020", "term":"TT820 .A5149 2020", "frequency":"", "creator":"", "title":"Knitting & crocheting all-in-one", "pubdate":"2020", "subject":"Knitting--Patterns", "altsubject":""}]
        // let results = [{"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B495%201998%20.U5", "term":"G3762.B495 1998 .U5", "frequency":"", "creator":"", "title":"Blackstone River Valley National Heritage Corridor, Massachusetts/Rhode Island", "pubdate":"1998", "subject":"John H. Chafee Blackstone River Valley National Heritage Corridor (Mass. and R.I.)--Maps", "altsubject":"", "bibid":"5568980"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B495%201999%20.U5", "term":"G3762.B495 1999 .U5", "frequency":"", "creator":"", "title":"Blackstone River Valley National Heritage Corridor, Massachusetts/Rhode Island", "pubdate":"1999", "subject":"John H. Chafee Blackstone River Valley National Heritage Corridor (Mass. and R.I.)--Maps", "altsubject":"", "bibid":"11797321"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B495%202000%20.U5", "term":"G3762.B495 2000 .U5", "frequency":"", "creator":"", "title":"Blackstone River Valley National Heritage Corridor, Massachusetts, Rhode Island", "pubdate":"2000", "subject":"John H. Chafee Blackstone River Valley National Heritage Corridor (Mass. and R.I.)--Maps", "altsubject":"", "bibid":"19660525"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B495%202003%20.U5", "term":"G3762.B495 2003 .U5", "frequency":"", "creator":"", "title":"Blackstone River Valley", "pubdate":"2003", "subject":"John H. Chafee Blackstone River Valley National Heritage Corridor (Mass. and R.I.)--Maps", "altsubject":"", "bibid":"19664821"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B495%202004%20.U5", "term":"G3762.B495 2004 .U5", "frequency":"", "creator":"", "title":"Blackstone River Valley National Heritage Corridor, Massachusetts, Rhode Island", "pubdate":"2004", "subject":"John H. Chafee Blackstone River Valley National Heritage Corridor (Mass and R.I.)--Maps", "altsubject":"", "bibid":"19658722"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B495%202006%20.U5", "term":"G3762.B495 2006 .U5", "frequency":"", "creator":"", "title":"Blackstone River Valley National Heritage Corridor, Massachusetts, Rhode Island", "pubdate":"2006", "subject":"John H. Chafee Blackstone River Valley National Heritage Corridor (Mass and R.I.)--Maps", "altsubject":"", "bibid":"19658918"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B49P2%202004%20.A7", "term":"G3762.B49P2 2004 .A7", "frequency":"", "creator":"", "title":"Blackstone Valley, Massachusetts, street map", "pubdate":"2004", "subject":"Roads--Blackstone River Valley (Mass. and R.I.)--Maps", "altsubject":"", "bibid":"14274188"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B4A5%201990%20.C3", "term":"G3762.B4A5 1990 .C3", "frequency":"", "creator":"", "title":"The Berkshires", "pubdate":"1990", "subject":"Berkshire Hills (Mass.)--Maps.", "altsubject":"", "bibid":"12770913"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B4E63%201997%20.R8", "term":"G3762.B4E63 1997 .R8", "frequency":"", "creator":"", "title":"Western Massachusetts bicycle and road map, bed & breakfast guide", "pubdate":"1997", "subject":"Bicycle trails--Massachusetts--Berkshire Hills--Maps", "altsubject":"", "bibid":"5569084"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B4E63%202004%20.R8", "term":"G3762.B4E63 2004 .R8", "frequency":"", "creator":"", "title":"Western Massachusetts road and bicycle map, bed & breakfast guide", "pubdate":"2004", "subject":"Bicycle trails--Massachusetts--Berkshire Hills--Maps", "altsubject":"", "bibid":"14637168"}, {"selected":"selected", "lookup":"", "term":"G3762.B4E635 1975 .G7", "frequency":"", "creator":"", "title":"The Berkshires", "pubdate":"1975", "subject":"Berkshire Hills (Mass.)--Maps.", "altsubject":"", "bibid":"5428687"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B4E635%201978%20.G7", "term":"G3762.B4E635 1978 .G7", "frequency":"", "creator":"", "title":"Circle tours, the Berkshires", "pubdate":"1978", "subject":"Berkshire Hills, Mass.--Maps.", "altsubject":"", "bibid":"5445127"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B4E635%201981%20.G7", "term":"G3762.B4E635 1981 .G7", "frequency":"", "creator":"", "title":"The Berkshires", "pubdate":"1981", "subject":"Berkshire Hills (Mass.)--Maps.", "altsubject":"", "bibid":"5463162"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B4E635%202001%20.R4", "term":"G3762.B4E635 2001 .R4", "frequency":"", "creator":"", "title":"The best of Berkshires, Massachusetts, north County featuring Adams, North Adams, Pittsfield,...", "pubdate":"2000", "subject":"Berkshire Hills (Mass.)--Maps.", "altsubject":"", "bibid":"13816560"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B4E635%202002%20.R4", "term":"G3762.B4E635 2002 .R4", "frequency":"", "creator":"", "title":"The best of Berkshires, Massachusetts, 2002", "pubdate":"2001", "subject":"Berkshire Hills (Mass.)--Maps.", "altsubject":"", "bibid":"13816576"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B4E635%202004%20.R4", "term":"G3762.B4E635 2004 .R4", "frequency":"", "creator":"", "title":"The best of the Berkshires, Massachusetts, 2004", "pubdate":"2003", "subject":"Berkshire Hills (Mass.)--Maps.", "altsubject":"", "bibid":"13816614"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B4E635%202005%20.R4", "term":"G3762.B4E635 2005 .R4", "frequency":"", "creator":"", "title":"The best of the Berkshires, Massachusetts, 2005", "pubdate":"2004", "subject":"Berkshire Hills (Mass.)--Maps.", "altsubject":"", "bibid":"13900397"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B4E635%202006%20.R4", "term":"G3762.B4E635 2006 .R4", "frequency":"", "creator":"", "title":"The best of the Berkshires, Massachusetts, 2006", "pubdate":"2005", "subject":"Berkshire Hills (Mass.)--Maps.", "altsubject":"", "bibid":"14527448"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B4E635%202007%20.R4", "term":"G3762.B4E635 2007 .R4", "frequency":"", "creator":"", "title":"The best of the Berkshires, Massachusetts, 2007", "pubdate":"2006", "subject":"Berkshire Hills (Mass.)--Maps.", "altsubject":"", "bibid":"15065556"}, {"lookup":"/lds/search.xqy?count=10&sort=score-desc&pg=1&precision=exact&qname=idx:lcclass&q=G3762.B4E635%202009%20.R4", "term":"G3762.B4E635 2009 .R4", "frequency":"", "creator":"", "title":"The best of the Berkshires, Massachusetts, 2009", "pubdate":"2008", "subject":"Berkshire Hills (Mass.)--Maps.", "altsubject":"", "bibid":"15684452"}]

        let selectedIndex = -1
        let c = 0
        for (let r of results){
          r['lookup'] = useConfigStore().returnUrls.shelfListing.slice(0, -1) + r['lookup']
          if (r.selected){
            selectedIndex = c
          }
          c++
        }
        // selectedIndex = selectedIndex - 1
        // if (selectedIndex > -1){
        //   results.splice(selectedIndex, 0, {
        //     term:'-----',
        //     title:'Would Appear Here',
        //     creator:'',
        //     pubdate:"------",
        //     lookup:'#'
        //   })
        // }





        return results

    },

    // sendErrorReportLog: function(log,filename,profileAsJson){
    //
    //   let url = useConfigStore().returnUrls.util + 'errorlog/'
    //
    //
    //   fetch(url, {
    //     method: 'POST',
    //     headers: {
    //       'Accept': 'application/json',
    //       'Content-Type': 'application/json',
    //       ...getAuthHeaders()
    //     },
    //     body: JSON.stringify({
    //       log: log,
    //       filename:filename,
    //       profile: profileAsJson
    //     })
    //   });
    //
    //
    // },



    checkVersionOutOfDate: async function(){


      let versionPath = (useConfigStore().returnUrls.env === 'production') ? 'version/editor' : 'version/editor/stage'

      let url = useConfigStore().returnUrls.util + versionPath + "?blastdacache=" + Date.now()
      let content

      try{


        const rawResponse = await fetch(url, {
          method: 'GET',
          headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json',
            ...getAuthHeaders()
          },

        });
        content = await rawResponse.json();
      }catch{
        // if sometihng network goes wrong just say were not out of date
        return false

      }

      let ourVer = useConfigStore().versionMajor + (useConfigStore().versionMinor * 0.1) + (useConfigStore().versionPatch* 0.01)
      let curVer = content.major + (content.minor* 0.1) + (content.patch* 0.01)
      console.log("ourVer:",ourVer,"curVer:",curVer)
      if (ourVer < curVer){
        return true
      }else{
        return false
      }


    },

    validUris: null, // start off null and will populate below

    /**
    * Do a head request (if ID) to validate a URI, store it in localstorage
    *
    * @param {string} uri - the uri to look for
    * @return {boolean} - is it valid or not
    */
    async validateCAMMModeURI(uri){

      if (this.validUris === null){
        // not populated yet, so try to populate
        if (window.localStorage.getItem("marva-valid-uris") === null){
          this.validUris = {}
        }else{
          this.validUris = JSON.parse(window.localStorage.getItem("marva-valid-uris"))
        }
      }

      // validUris should be a obj here with keys of uris

      if (typeof this.validUris[uri] == 'undefined'){

        // make req
        let options = {}
        if (uri.indexOf('id.loc.gov')>-1){
          options = {method: 'HEAD' }
        }


        let req = await fetch(uri,options)
        console.log(req)
        if (req.status == 200){

          let preflabel = req.headers.get("x-preflabel");
          if (req.headers.get("x-preflabel-encoded")){
            preflabel = decodeURIComponent(req.headers.get("x-preflabel-encoded"));
          }
          this.validUris[uri] = preflabel
          console.log("this.validUris",this.validUris)
          window.localStorage.setItem("marva-valid-uris", JSON.stringify(this.validUris))
          return preflabel
        }else{
          return false
        }




      }else{
        // we only put it in the local storage if we dereferenced it

        return this.validUris[uri]

      }


    },

    async linkedDataBooksellerScrape(isbn, site, lccn){
      let returnUrls = useConfigStore().returnUrls
      let opts = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        },
        body: JSON.stringify({ isbn: isbn || '', site: site, lccn: lccn || '' })
      }
      let url = returnUrls.util + 'ld-panel-enrichment/scrape'
      let r = await fetch(url, opts)
      return { status: r.status, data: r.status === 503 ? null : await r.json() }
    },

    /**
    * Ask the util service for WorldCat metadata related to an ISBN.
    * A WorldCat failure is not critical, on any error (network, non-200, non-JSON body,
    * or missing credentials on the backend) an empty result is returned so the rest of
    * the linked data build (Google Books, contributors, etc.) can continue.
    * @param {string} isbn
    * @return {object} - {status, results:{isbns:[], records:[]}}
    */
    async linkedDataBaseRelated(isbn){
      let returnUrls = useConfigStore().returnUrls
      let empty = { status: { status: 'error' }, results: { isbns: [], records: [] } }
      try {
        let r = await fetch(returnUrls.util + 'worldcat/relatedmeta/:' + isbn, { headers: getAuthHeaders() })
        if (!r.ok){
          console.warn("linkedDataBaseRelated: worldcat request failed", r.status)
          return empty
        }
        let data = await r.json()
        console.log("linkedDataBaseRelated data:",data)
        if (!data || !data.results){
          return empty
        }
        if (!Array.isArray(data.results.isbns)){ data.results.isbns = [] }
        if (!Array.isArray(data.results.records)){ data.results.records = [] }
        return data
      } catch (e) {
        console.warn("linkedDataBaseRelated: worldcat lookup error", e)
        return empty
      }
    },


    async linkedDataAllGoogleBooksByIsbns(isbns){

      let promises = isbns.map(isbn => {
        let url = `https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`;
        return fetch(url).then(response => response.json());
      });

      try {
        let results = await Promise.all(promises);
        return results;
      } catch (error) {
        console.error("Error fetching from Google Books API:", error);
        return [];
      }

    },

    linkedDataExtractGoogleBooks(data) {
      const extractedData = [];

      if (!Array.isArray(data)) {
          console.warn("Input is not an array.");
          return extractedData;
      }

      data.forEach(topLevelEntry => {
          // Check if topLevelEntry is an object and has an 'items' array
          if (topLevelEntry && typeof topLevelEntry === 'object' && Array.isArray(topLevelEntry.items)) {
              topLevelEntry.items.forEach(item => {
                  // Check if item is an object and has an 'id'
                  if (item && typeof item === 'object' && item.id) {
                      const itemId = item.id;

                      // Check for volumeInfo
                      if (item.volumeInfo && typeof item.volumeInfo === 'object') {
                          const volumeInfo = item.volumeInfo;

                          // Extract description
                          if (typeof volumeInfo.description === 'string') {
                              const newDescription = {
                                  id: itemId,
                                  type: 'googleBooks',
                                  dataType: 'description',
                                  value: volumeInfo.description
                              };
                              if (!extractedData.some(entry =>
                                  entry.type === newDescription.type &&
                                  entry.value === newDescription.value
                              )) {
                                  extractedData.push(newDescription);
                              }
                          }

                          // Extract subtitle
                          if (typeof volumeInfo.subtitle === 'string') {
                              const newSubtitle = {
                                  id: itemId,
                                  type: 'googleBooks',
                                  dataType: 'subtitle',
                                  value: volumeInfo.subtitle
                              };
                              if (!extractedData.some(entry =>
                                  entry.type === newSubtitle.type &&
                                  entry.value === newSubtitle.value
                              )) {
                                  extractedData.push(newSubtitle);
                              }
                          }

                          // Extract thumbnail
                          if (volumeInfo.imageLinks && typeof volumeInfo.imageLinks === 'object') {
                              let thumbnailUrl = null;
                              if (typeof volumeInfo.imageLinks.thumbnail === 'string') {
                                  thumbnailUrl = volumeInfo.imageLinks.thumbnail;
                              } else if (typeof volumeInfo.imageLinks.smallThumbnail === 'string') {
                                  // Fallback to smallThumbnail if thumbnail is not available
                                  thumbnailUrl = volumeInfo.imageLinks.smallThumbnail;
                              }

                              if (thumbnailUrl !== null) {
                                  const newThumbnail = {
                                      id: itemId,
                                      type: 'googleBooks',
                                      dataType: 'thumbnail', // Still categorized as 'thumbnail'
                                      value: thumbnailUrl
                                  };
                                  if (!extractedData.some(entry =>
                                      entry.type === newThumbnail.type &&
                                      entry.value === newThumbnail.value
                                  )) {
                                      extractedData.push(newThumbnail);
                                  }
                              }
                          }
                      }
                  } else {
                      // console.warn("Item is malformed or missing ID:", item);
                  }
              });
          } else {
              // console.warn("Top-level entry is malformed or missing 'items' array:", topLevelEntry);
          }
      });

      return extractedData;
    },

    linkedDataExtractOclcMarc(dataInput) {
      const extractedResults = [];

      // Check if the overall dataInput is an object and has the 'records' key
      if (!dataInput || typeof dataInput !== 'object' || !Array.isArray(dataInput.records)) {
          // console.warn("Input data is not in the expected format or 'records' array is missing.");
          return extractedResults;
      }

      dataInput.records.forEach(record => {
          // Ensure record is an object
          if (!record || typeof record !== 'object') {
              // console.warn("Skipping invalid record (not an object).");
              return; // Skip this record
          }

          const oclcNumber = record.oclcNumber;
          // Ensure oclcNumber is present
          if (!oclcNumber) {
              // console.warn("Skipping record due to missing oclcNumber.");
              return; // Skip this record
          }

          const marcJSON = record.marcJSON;
          // Ensure marcJSON is an object
          if (!marcJSON || typeof marcJSON !== 'object') {
              // console.warn(`Skipping record ${oclcNumber} due to missing or invalid marcJSON.`);
              return; // Skip this record
          }

          const marcFields = marcJSON.fields;
          // Ensure marcFields is an array
          if (!Array.isArray(marcFields)) {
              // console.warn(`Skipping record ${oclcNumber} due to missing or invalid marcJSON.fields.`);
              return; // Skip this record
          }

          marcFields.forEach(fieldObj => {
              // Ensure fieldObj is a non-empty object
              if (!fieldObj || typeof fieldObj !== 'object' || Object.keys(fieldObj).length === 0) {
                  // console.warn(`Skipping invalid field object in record ${oclcNumber}.`);
                  return; // Skip this field object
              }

              const marcTag = Object.keys(fieldObj)[0];
              const fieldData = fieldObj[marcTag];

              // Process only if fieldData is an object (which variable fields should be)
              // and has a subfields array. This check is crucial.
              if (typeof fieldData !== 'object' || fieldData === null || !Array.isArray(fieldData.subfields)) {
                  // This will correctly skip control fields (like 001 which have string values, not objects with subfields)
                  // and variable fields that might be malformed without a subfields array.
                  return; // Skip this field
              }

              const subfieldsList = fieldData.subfields;

              // Rule 1: 505 subfield a, tag it toc
              if (marcTag === "505") {
                  subfieldsList.forEach(sfDict => {
                      if (sfDict && typeof sfDict === 'object' && sfDict.hasOwnProperty('a')) {
                          extractedResults.push({
                              id: oclcNumber,
                              type: "oclc",
                              dataType: "toc",
                              value: sfDict.a
                          });
                      }
                  });
              }
              // Rule 2: 520 subfield a, tag it description
              else if (marcTag === "520") {
                  subfieldsList.forEach(sfDict => {
                      if (sfDict && typeof sfDict === 'object' && sfDict.hasOwnProperty('a')) {
                          extractedResults.push({
                              id: oclcNumber,
                              type: "oclc",
                              dataType: "description",
                              value: sfDict.a
                          });
                      }
                  });
              }
              // Rule 3: 245 subfield b, tag it subtitle
              else if (marcTag === "245") {
                  subfieldsList.forEach(sfDict => {
                      if (sfDict && typeof sfDict === 'object' && sfDict.hasOwnProperty('b')) {
                          extractedResults.push({
                              id: oclcNumber,
                              type: "oclc",
                              dataType: "subtitle",
                              value: sfDict.b
                          });
                      }
                  });
              }
              else if (marcTag === "655") {

                let allSFields = {}
                  subfieldsList.forEach(sfDict => {
                    allSFields[Object.keys(sfDict)[0]] = sfDict[Object.keys(sfDict)[0]]
                  });
                  if (allSFields['2'] && allSFields['2'] === 'lcgft' && allSFields.hasOwnProperty('a')) {
                      extractedResults.push({
                          id: oclcNumber,
                          type: "oclc",
                          dataType: "genre",
                          value: allSFields.a
                      });
                  }
              }
              // Rule 4: Any 6XX field when indicator 2 is '0'
              // Keep all subfields for this 6XX field occurrence together.
              else if (marcTag.length === 3 && marcTag.startsWith('6') && !isNaN(parseInt(marcTag.substring(1)))) {
                  const indicator2 = fieldData.ind2;
                  if (indicator2 === "0") { // Indicator 2 must be the string "0"
                      // Only add an entry if there are actual subfields in this 6XX field.
                      if (subfieldsList.length > 0) {
                          extractedResults.push({
                              id: oclcNumber,
                              type: "oclc",
                              dataType: "6xx",
                              original_tag: marcTag,
                              value: subfieldsList // Store the array of subfield objects
                          });
                      }
                  }
              }
          });
      });

      return extractedResults;
    },

    async linkedDataLCSHContributors(contributorsUris){


      let url = useConfigStore().returnUrls.util + 'related/works/contributor'

      const rawResponse = await fetch(url, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        },
        //signal: AbortSignal.timeout(5000),
        body: JSON.stringify({uris: contributorsUris})
      });

      const content = await rawResponse.json();

      return content

    },

    async linkedDataLCSHContributorsExtract(data){
      // TODO: Implement extraction logic
      if (data){
        // console.log("linkedDataLCSHContributorsExtract data:",data)

        for (let lccnUri of Object.keys(data)){

          if (!data[lccnUri] || !data[lccnUri].results) continue

          let workUrls = data[lccnUri].results.map(work => work.uri.replace("http://","https://") + '.json');

            let workPromises = workUrls.map(url => fetch(url).then(response => response.json()));

            try {
              let workResults = await Promise.all(workPromises);
              // console.log("workResults", workResults);
              // Now process each workResult
              for (let workData of workResults) {
                // Process workData
                // console.log("Processing workData:", workData);

                let lookup = {}
                let lcshList = []

                for (let g of workData){

                  if (g && g['@id'] && g['@id'].startsWith('_:')){
                    lookup[g['@id']] = {}
                    if (g['@type'] && g['@type'].length > 0){
                      lookup[g['@id']]['@type'] = g['@type'][0]
                    }
                    if (g['http://www.loc.gov/mads/rdf/v1#authoritativeLabel'] && g['http://www.loc.gov/mads/rdf/v1#authoritativeLabel'].length > 0){
                      lookup[g['@id']]['label'] = g['http://www.loc.gov/mads/rdf/v1#authoritativeLabel'][0]['@value']
                    }else{
                      if (g['http://www.w3.org/2000/01/rdf-schema#label'] && g['http://www.w3.org/2000/01/rdf-schema#label'].length > 0){
                      lookup[g['@id']]['label'] = g['http://www.w3.org/2000/01/rdf-schema#label'][0]['@value']
                      }
                    }

                    if (g['http://id.loc.gov/ontologies/bflc/marcKey'] && g['http://id.loc.gov/ontologies/bflc/marcKey'].length > 0){
                      lookup[g['@id']]['marcKey'] = g['http://id.loc.gov/ontologies/bflc/marcKey'][0]['@value']
                    }

                  }

                  if (g['@id'].startsWith('http://id.loc.gov/resources/works')){
                    lcshList.push(g)
                  }


                }

                if (lcshList.length > 0) {
                  lcshList = lcshList.reduce((prev, current) => {
                  return (Object.keys(prev).length > Object.keys(current).length) ? prev : current;
                  });
                } else {
                  lcshList = {}; // Or handle as an error/empty case
                }
                if (lcshList && lcshList['http://id.loc.gov/ontologies/bibframe/subject']){
                  lcshList = lcshList['http://id.loc.gov/ontologies/bibframe/subject']
                }
                if (lcshList && lcshList.length > 0){
                  for (let lcsh of lcshList) {
                      // find the lcsh in the main graph


                      let userData = {
                          "@root": "http://id.loc.gov/ontologies/bibframe/subject",
                          "http://id.loc.gov/ontologies/bibframe/subject": [{
                              "@guid": short.generate(),
                              "@type": "http://www.loc.gov/mads/rdf/v1#ComplexSubject",
                              "http://www.w3.org/2000/01/rdf-schema#label": [{
                                  "@guid": short.generate(),
                                  "http://www.w3.org/2000/01/rdf-schema#label": null
                              }],
                              "http://www.loc.gov/mads/rdf/v1#authoritativeLabel": [{
                                  "@guid": short.generate(),
                                  "http://www.loc.gov/mads/rdf/v1#authoritativeLabel": null
                              }],
                              "http://www.loc.gov/mads/rdf/v1#isMemberOfMADSScheme": [{
                                  "@guid": short.generate(),
                                  "@type": "http://www.loc.gov/mads/rdf/v1#MADSScheme",
                                  "@id": "http://id.loc.gov/authorities/subjects",
                                  "http://www.w3.org/2000/01/rdf-schema#label": [{
                                      "@guid": short.generate(),
                                      "http://www.w3.org/2000/01/rdf-schema#label": "Library of Congress Subject Headings",
                                      "@language": "en"
                                  }]
                              }],
                              "http://www.loc.gov/mads/rdf/v1#componentList": [

                              ],
                              "http://id.loc.gov/ontologies/bibframe/source": [{
                                  "@guid": short.generate(),
                                  "@type": "http://id.loc.gov/ontologies/bibframe/Source",
                                  "@id": "http://id.loc.gov/authorities/subjects",
                                  "http://www.w3.org/2000/01/rdf-schema#label": [{
                                      "@guid": short.generate(),
                                      "http://www.w3.org/2000/01/rdf-schema#label": "Library of Congress Subject Headings",
                                      "@language": "en"
                                  }]
                              }]
                          }]
                      }
                      for (let g of workData) {
                          if (g['@id'] === lcsh['@id']) {

                              if (g['@type'] && g['@type'].indexOf('http://www.loc.gov/mads/rdf/v1#ComplexSubject') > -1) {

                                  // console.log("Complex Subject:", g);




                                  if (g['http://www.loc.gov/mads/rdf/v1#componentList'] && g['http://www.loc.gov/mads/rdf/v1#componentList'].length > 0) {
                                      let components = g['http://www.loc.gov/mads/rdf/v1#componentList'][0]['@list'];
                                      for (let component of components) {
                                          // now find this in the graph...
                                          // console.log("component:", component);
                                          let userValueComponent = {
                                              "@guid": short.generate(),
                                              "@type": null,
                                              // "@id": "http://id.loc.gov/authorities/subjects/sh85036614",
                                              "http://www.w3.org/2000/01/rdf-schema#label": [{
                                                  "@guid": short.generate(),
                                                  "http://www.w3.org/2000/01/rdf-schema#label": null,
                                              }],
                                              "http://id.loc.gov/ontologies/bflc/marcKey": [{
                                                  "@guid": short.generate(),
                                                  "http://id.loc.gov/ontologies/bflc/marcKey": null
                                              }]
                                          }
                                          for (let g2 of workData) {
                                              if (g2['@id'] === component['@id']) {
                                                  // console.log("component g2:", g2);
                                                  if (g2['@id']) {
                                                      userValueComponent['@id'] = g2['@id']
                                                  }
                                                  if (g2['@type'] && g2['@type'].length > 0) {
                                                      userValueComponent['@type'] = g2['@type'][0]
                                                  }
                                                  if (g2['http://www.loc.gov/mads/rdf/v1#authoritativeLabel'] && g2['http://www.loc.gov/mads/rdf/v1#authoritativeLabel'].length > 0) {
                                                      userValueComponent['http://www.w3.org/2000/01/rdf-schema#label'][0]['http://www.w3.org/2000/01/rdf-schema#label'] = g2['http://www.loc.gov/mads/rdf/v1#authoritativeLabel'][0]['@value']
                                                  } else if (g2['http://www.w3.org/2000/01/rdf-schema#label'] && g2['http://www.w3.org/2000/01/rdf-schema#label'].length > 0) {
                                                      userValueComponent['http://www.w3.org/2000/01/rdf-schema#label'][0]['http://www.w3.org/2000/01/rdf-schema#label'] = g2['http://www.w3.org/2000/01/rdf-schema#label'][0]['@value']
                                                  }

                                                  if (g2['http://id.loc.gov/ontologies/bflc/marcKey'] && g2['http://id.loc.gov/ontologies/bflc/marcKey'].length > 0) {
                                                      userValueComponent['http://id.loc.gov/ontologies/bflc/marcKey'][0]['http://id.loc.gov/ontologies/bflc/marcKey'] = g2['http://id.loc.gov/ontologies/bflc/marcKey'][0]['@value']
                                                  }
                                              }
                                          }
                                          // console.log("userValueComponent:", userValueComponent);
                                          userData['http://id.loc.gov/ontologies/bibframe/subject'][0]['http://www.loc.gov/mads/rdf/v1#componentList'].push(userValueComponent);
                                      }
                                  }


                              } else {
                                  // simple subject
                              }

                          }


                      }



                  }


                }

                // console.log("lcshList:", lcshList);
                // console.log("lookup:", lookup);



              }
            } catch (error) {
              console.error("Error fetching work data:", error);
            }


        }


      }
      await new Promise(r => setTimeout(r, 5000));

      return [':)'];
    },


    fetchLastSystemDate: async function(url) {

      let basePath = url.split('id.loc.gov/')[1];

      let bfdbUrl = useConfigStore().returnUrls.bfdb + basePath + '.doc.xml' + "?blastdacache=" + Date.now();

      let results
      try {
        results = await fetch(bfdbUrl);
      } catch (error) {

        // try ID
        let id = basePath.split('/').pop()
        let idUrl = useConfigStore().returnUrls.id + 'data/bibs/' + id + '.mets.xml' + "?blastdacache=" + Date.now();
        try {
          results = await fetch(idUrl);
        } catch (error) {
          console.error("Error fetching from bfdbUrl and idUrl:", error);
          return null; // Return null if both fetches fail
        }
      }

      results = await results.text();
      const parser = new DOMParser();
      const xmlDoc = parser.parseFromString(results, "application/xml");
      const metsHdr = xmlDoc.getElementsByTagNameNS("http://www.loc.gov/METS/", "metsHdr")[0];
      if (metsHdr) {
        results = metsHdr.getAttribute("LASTMODDATE");
      } else {
        results = null;
      }

      return results
    },

    async saveUserPrefs(user){
      let url = useConfigStore().returnUrls.util + 'prefs/' + user
      let data = {}

      if (window.localStorage.getItem('marva-preferences')){
        let prefs = JSON.parse(window.localStorage.getItem('marva-preferences'))
        data["prefs"] = prefs
      } else {
        console.warn("Couldn't find preferences to save.")
      }
      if (window.localStorage.getItem('marva-scriptShifterOptions')){
        let scriptShifterOptions = JSON.parse(window.localStorage.getItem('marva-scriptShifterOptions'))
        data["scriptShifterOptions"] = scriptShifterOptions
      } else {
        console.warn("Couldn't find ScriptShifter preferences to save.")
      }
      if (window.localStorage.getItem('marva-diacriticUse')){
        let diacriticUse = JSON.parse(window.localStorage.getItem('marva-diacriticUse'))
        data["diacriticUse"] = diacriticUse
      } else {
        console.warn("Couldn't find Diacritic preferences to save.")
      }

      if (window.localStorage.getItem('marva-componentLibrary')){
        let marvaComponentLibrary = JSON.parse(window.localStorage.getItem('marva-componentLibrary'))
        data["marvaComponentLibrary"] = marvaComponentLibrary
      } else {
        console.warn("Couldn't find marva-componentLibrary preferences to save.")
      }

      const rawResponse = await fetch(url, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        },
        body: JSON.stringify(data)
      });

      const content = await rawResponse.json();

      return content
    },
    /**
    * Get all users with cataloger ID info
    * @async
    * @return {array} - array of user objects
    */
    queryUsers: async function(){
      let url = useConfigStore().returnUrls.util + 'users'

      try {
        let response = await fetch(url, {
          headers: {
            'Accept': 'application/json',
            ...getAuthHeaders()
          }
        })

        if (!response.ok){
          console.warn('queryUsers failed:', response.status)
          return []
        }

        let data = await response.json()
        return data.results || []
      } catch(err) {
        console.warn('queryUsers error:', err)
        return []
      }
    },

    /**
    * Query the event log
    * @async
    * @param {object} params - query params: eId, lccn, instanceId, username, region, limit
    * @return {array} - array of event objects
    */
    queryEvents: async function(params = {}){
      let url = useConfigStore().returnUrls.util + 'events'

      let queryParts = []
      for (let key of ['eId', 'lccn', 'instanceId', 'username', 'region', 'limit']){
        if (params[key] != null){
          queryParts.push(`${key}=${encodeURIComponent(params[key])}`)
        }
      }
      if (queryParts.length > 0){
        url += '?' + queryParts.join('&')
      }

      try {
        let response = await fetch(url, {
          headers: {
            'Accept': 'application/json',
            ...getAuthHeaders()
          }
        })

        if (!response.ok){
          console.warn('queryEvents failed:', response.status)
          return []
        }

        let data = await response.json()
        return data.results || []
      } catch(err) {
        console.warn('queryEvents error:', err)
        return []
      }
    },

    /**
    * Update the cataloger ID for a user
    * @async
    * @param {string} username - the username (must match JWT)
    * @param {string} catId - the cataloger code
    * @return {boolean} - true if updated successfully
    */
    updateUserCatId: async function(username, catId){
      let url = useConfigStore().returnUrls.util + 'users/' + encodeURIComponent(username) + '/catId'

      try {
        let response = await fetch(url, {
          method: 'PUT',
          headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json',
            ...getAuthHeaders()
          },
          body: JSON.stringify({ catId: catId })
        })

        if (!response.ok){
          console.warn('updateUserCatId failed:', response.status, await response.text())
          return false
        }

        return true
      } catch(err) {
        console.warn('updateUserCatId error:', err)
        return false
      }
    },

    /**
    * Log an event to the backend reporting endpoint
    * @async
    * @param {string} username - the authenticated username (must match JWT)
    * @param {string} eventType - e.g. "LOAD_FROM_LCCN", "LOAD_FROM_COPYCAT", "CREATED_RECORD"
    * @param {object} opts - optional fields: eId, lccn, instanceId, metadata
    * @return {boolean} - true if the event was logged successfully
    */
    logEvent: async function(username, eventType, opts = {}){
      let url = useConfigStore().returnUrls.util + 'events'

      let body = {
        username: username,
        eventType: eventType
      }

      if (opts.eId) body.eId = opts.eId
      if (opts.lccn) body.lccn = opts.lccn
      if (opts.instanceId) body.instanceId = opts.instanceId
      if (opts.metadata) body.metadata = opts.metadata

      try {
        let response = await fetch(url, {
          method: 'POST',
          headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json',
            ...getAuthHeaders()
          },
          body: JSON.stringify(body)
        })

        if (!response.ok){
          console.warn('logEvent failed:', response.status, await response.text())
          return false
        }

        return true
      } catch(err) {
        console.warn('logEvent error:', err)
        return false
      }
    },

    async fetchUserPrefs(user){
      let url = useConfigStore().returnUrls.util + 'prefs/' + user

      const rawResponse = await fetch(url, {
        method: 'GET',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        }
      });

      const content = await rawResponse.json();

      return content
    },

    async fetchAuthMarc(lccn, syncNar = false){
      // let url = "https://preprod-8080.id.loc.gov/authorities/names/" + lccn + ".marcxml.xml" // TODO: 8080 for production
      if (syncNar){
        let url = `https://preprod-8080.id.loc.gov/controllers/xqapi-temp-fetch-and-load.xqy?lccn=${lccn}`
        // let url = `https://c2vlpndmsojump01.loc.gov/foliar/api/fetch_and_load/name?lccn=${lccn}&serialization=json`
        // let url = `https://10.52.149.98:8001/foliar/api/fetch_and_load/name?lccn=${lccn}&serialization=json`
        // let options = {headers: {'Content-Type': 'application/json', 'Accept': 'application/json'}, mode: "cors"}
        let sync = await fetch(url)
      }
      let url = `https://preprod-8080.id.loc.gov/authorities/names/${lccn}.marcxml.xml` //"https://preprod-8080.id.loc.gov/authorities/names/" + lccn + ".marcxml.xml"
      // let marcXML = await this.fetchSimpleLookup(url, true)
      let marcXml = await fetch(url, {cache: 'no-cache'})
      let text = await marcXml.text()
      return text
    },

    async fetchBCP47Codes(string, hint=false){
      // 8288
      let url = "https://preprod-8080.id.loc.gov/controllers/xqapi-determine-bcp47.xqy?serialization=application/json&string=" + encodeURIComponent(string) + "&includelatn=false"
      if (hint){
        url = url + "&hint=" + hint
      }
      let resp = await this.fetchSimpleLookup(url)

      return resp
    },

    async fetchFolioLastMod(url){
      try {
        let resp = await fetch(url)
        if (!resp.ok) {
          let text = await resp.text()
          throw new Error(text || `HTTP ${resp.status}`)
        }
        return await resp.json()
      } catch (e) {
        throw new Error("Failed to fetch FOLIO's LastMod: ", e)
      }
    },

    async formatMarc(xml, sType, tType){
      if (!xml){
        return ""
      }

      let url = useConfigStore().returnUrls.util + 'marcformat'

      const rawResponse = await fetch(url, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        },
        body: JSON.stringify({
          mrc: xml,
          sourceType: sType,
          targetType: tType,
        })
      });

      if (rawResponse.status == 404) { return false}
      const content = await rawResponse.json();
      return content
    },


}


export default utilsNetwork;